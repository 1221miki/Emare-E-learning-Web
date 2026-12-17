/**
 * jitsiRecorderService.js
 *
 * Automated audio + video recording service for live classes (Jitsi, Zoom,
 * Google Meet, Custom). Captures live session media, streams encrypted chunks
 * continuously to the server every 4s so recordings survive browser closes,
 * handles upload progress/retries, and publishes automatically when the class ends.
 */

import { liveSessionService } from './api';
import { emitRecordingHeartbeat } from './socket';

const pickSupportedMimeType = () => {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
        'video/mp4'
    ];
    return candidates.find((c) => {
        try {
            return MediaRecorder.isTypeSupported(c);
        } catch {
            return false;
        }
    }) || '';
};

export class LiveSessionRecorder {
    constructor(sessionId, options = {}) {
        this.sessionId = sessionId;
        this.options = options;
        this.mediaRecorder = null;
        this.recordedChunks = [];
        this.stream = null;
        this.streamsToStop = [];
        this.audioContext = null;
        this.startTime = null;
        this.status = 'not_started'; // 'recording' | 'processing' | 'uploading' | 'published' | 'ready' | 'failed'
        this.timerInterval = null;
        this.heartbeatInterval = null;
        this.elapsedSeconds = 0;
        this.chunkIndex = 0;
        this.pendingChunkUploads = Promise.resolve();
        this.uploadedChunksCount = 0;
        this.stopped = false;
        this._beforeUnloadHandler = null;

        this.onStatusChange = options.onStatusChange || (() => {});
        this.onTimerTick = options.onTimerTick || (() => {});
        this.onProgress = options.onProgress || (() => {});
        this.onChunkUploaded = options.onChunkUploaded || (() => {});
    }

    setStatus(newStatus, progress = null) {
        this.status = newStatus;
        this.onStatusChange(newStatus);
        if (typeof progress === 'number') {
            this.onProgress(progress);
        }
    }

    /**
     * Acquire audio+video MediaStream automatically without requiring manual steps.
     * Supports optional display capture (when invoked in a user gesture) with
     * automatic fallback to camera+microphone or microphone-only capture.
     */
    async _acquireMediaStream() {
        if (!navigator.mediaDevices) return null;

        const preferDisplay = this.options.preferDisplayCapture === true &&
            typeof navigator.mediaDevices.getDisplayMedia === 'function';

        if (preferDisplay) {
            try {
                const displayStream = await navigator.mediaDevices.getDisplayMedia({
                    video: { frameRate: { ideal: 15, max: 30 } },
                    audio: true
                });
                this.streamsToStop.push(displayStream);

                // Mix microphone audio into display stream when available
                let micStream = null;
                if (typeof navigator.mediaDevices.getUserMedia === 'function') {
                    micStream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
                    if (micStream) this.streamsToStop.push(micStream);
                }

                const combined = this._mergeVideoAndAudioTracks(displayStream, micStream);
                return combined || displayStream;
            } catch (err) {
                console.info('[LiveSessionRecorder] Display capture skipped/cancelled, falling back to camera+mic:', err.message);
            }
        }

        if (typeof navigator.mediaDevices.getUserMedia === 'function') {
            try {
                const camMic = await navigator.mediaDevices.getUserMedia({
                    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 } },
                    audio: true
                });
                this.streamsToStop.push(camMic);
                return camMic;
            } catch {
                // Retry audio-only if camera is busy inside external conference app or absent
                try {
                    const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
                    this.streamsToStop.push(audioOnly);
                    return audioOnly;
                } catch (audioErr) {
                    console.info('[LiveSessionRecorder] Browser media devices unavailable:', audioErr.message);
                }
            }
        }

        return null;
    }

    _mergeVideoAndAudioTracks(primaryStream, secondaryAudioStream) {
        try {
            const videoTracks = primaryStream ? primaryStream.getVideoTracks() : [];
            const primaryAudio = primaryStream ? primaryStream.getAudioTracks() : [];
            const secAudio = secondaryAudioStream ? secondaryAudioStream.getAudioTracks() : [];

            if (primaryAudio.length === 0 && secAudio.length === 0) {
                return new MediaStream(videoTracks);
            }
            if (primaryAudio.length > 0 && secAudio.length === 0) {
                return primaryStream;
            }

            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) {
                return new MediaStream([...videoTracks, ...primaryAudio, ...secAudio]);
            }

            this.audioContext = new AudioCtx();
            const destination = this.audioContext.createMediaStreamDestination();
            if (primaryAudio.length > 0) {
                const src1 = this.audioContext.createMediaStreamSource(new MediaStream(primaryAudio));
                src1.connect(destination);
            }
            if (secAudio.length > 0) {
                const src2 = this.audioContext.createMediaStreamSource(new MediaStream(secAudio));
                src2.connect(destination);
            }
            return new MediaStream([...videoTracks, ...destination.stream.getAudioTracks()]);
        } catch {
            return primaryStream;
        }
    }

    _enqueueChunkUpload(chunkBlob, mimeType) {
        if (!chunkBlob || chunkBlob.size === 0 || !this.sessionId) return;
        const idx = this.chunkIndex++;
        const cleanMime = String(mimeType || 'video/webm').split(';')[0].trim() || 'video/webm';
        const uploadBlob = chunkBlob.type === cleanMime ? chunkBlob : new Blob([chunkBlob], { type: cleanMime });

        this.pendingChunkUploads = this.pendingChunkUploads.then(async () => {
            for (let attempt = 1; attempt <= 2; attempt++) {
                try {
                    const formData = new FormData();
                    formData.append('chunk', uploadBlob, `chunk_${idx}.webm`);
                    formData.append('chunkIndex', String(idx));
                    formData.append('mimeType', cleanMime);
                    await liveSessionService.uploadRecordingChunk(this.sessionId, formData);
                    this.uploadedChunksCount += 1;
                    this.onChunkUploaded(this.uploadedChunksCount);
                    return;
                } catch (err) {
                    if (attempt === 2) {
                        console.warn('[LiveSessionRecorder] Chunk upload notice:', err.message);
                    }
                }
            }
        });
    }

    _registerUnloadBeacon() {
        this._unregisterUnloadBeacon();
        this._beforeUnloadHandler = () => {
            try {
                if (this.stopped || !this.sessionId) return;
                const duration = this.elapsedSeconds || Math.floor((Date.now() - (this.startTime || Date.now())) / 1000);
                if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
                    try { this.mediaRecorder.requestData(); } catch { /* noop */ }
                }
                if (navigator.sendBeacon) {
                    const url = liveSessionService.getBeaconStopUrl(this.sessionId);
                    const payload = new Blob([JSON.stringify({ duration })], { type: 'application/json' });
                    navigator.sendBeacon(url, payload);
                }
            } catch {
                // Best-effort close protection
            }
        };
        window.addEventListener('pagehide', this._beforeUnloadHandler);
        window.addEventListener('beforeunload', this._beforeUnloadHandler);
    }

    _unregisterUnloadBeacon() {
        if (!this._beforeUnloadHandler) return;
        window.removeEventListener('pagehide', this._beforeUnloadHandler);
        window.removeEventListener('beforeunload', this._beforeUnloadHandler);
        this._beforeUnloadHandler = null;
    }

    /**
     * Start automatic recording when instructor begins live class.
     */
    async start(jitsiApi = null) {
        try {
            this.stopped = false;
            this.recordedChunks = [];
            this.chunkIndex = 0;
            this.uploadedChunksCount = 0;
            this.startTime = Date.now();
            this.setStatus('recording', 0);

            // 1. Ensure backend session/recording record is marked Recording immediately
            try {
                await liveSessionService.startRecording(this.sessionId);
            } catch (err) {
                console.warn('[LiveSessionRecorder] Backend startRecording notice:', err.message);
            }

            // 2. Live timer & socket heartbeat
            clearInterval(this.timerInterval);
            this.timerInterval = setInterval(() => {
                this.elapsedSeconds = Math.floor((Date.now() - this.startTime) / 1000);
                this.onTimerTick(this.elapsedSeconds);
            }, 1000);

            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = setInterval(() => {
                emitRecordingHeartbeat();
            }, 8000);

            this._registerUnloadBeacon();

            // 3. Also trigger native Jitsi file recording command if Jitsi API is attached
            if (jitsiApi && typeof jitsiApi.executeCommand === 'function') {
                try {
                    jitsiApi.executeCommand('startRecording', {
                        mode: 'file',
                        shouldShare: true
                    });
                } catch {
                    // Public Jitsi may reject server-side Jibri command; MediaRecorder handles capture
                }
            }

            // 4. Start browser MediaRecorder capture automatically
            const shouldCapture = this.options.enableMediaCapture !== false;
            if (shouldCapture && typeof MediaRecorder !== 'undefined') {
                const mediaStream = await this._acquireMediaStream();
                if (mediaStream) {
                    this.stream = mediaStream;
                    const mimeType = pickSupportedMimeType();
                    const mrOptions = mimeType ? { mimeType } : undefined;
                    this.mediaRecorder = new MediaRecorder(mediaStream, mrOptions);

                    this.mediaRecorder.ondataavailable = (event) => {
                        if (event.data && event.data.size > 0) {
                            this.recordedChunks.push(event.data);
                            this._enqueueChunkUpload(event.data, this.mediaRecorder?.mimeType || mimeType);
                        }
                    };

                    // Stream chunks every 4 seconds so server persists partial progress reliably
                    this.mediaRecorder.start(4000);
                }
            }

            return true;
        } catch (err) {
            console.error('[LiveSessionRecorder] Failed to start recording:', err);
            this.setStatus('failed', 0);
            throw err;
        }
    }

    _cleanupResources() {
        clearInterval(this.timerInterval);
        clearInterval(this.heartbeatInterval);
        this.timerInterval = null;
        this.heartbeatInterval = null;
        this._unregisterUnloadBeacon();

        this.streamsToStop.forEach((s) => {
            try {
                s.getTracks().forEach((track) => track.stop());
            } catch { /* noop */ }
        });
        this.streamsToStop = [];

        if (this.stream) {
            try {
                this.stream.getTracks().forEach((track) => track.stop());
            } catch { /* noop */ }
            this.stream = null;
        }

        if (this.audioContext) {
            try { this.audioContext.close(); } catch { /* noop */ }
            this.audioContext = null;
        }
    }

    /**
     * Stop recording, finalize uploaded chunks or upload the complete recording
     * with automatic retry, end the live session, and return saved recording metadata.
     */
    async stop(jitsiApi = null) {
        if (this.stopped) return null;
        this.stopped = true;
        this.setStatus('processing', 15);

        const duration = Math.max(
            1,
            this.elapsedSeconds || Math.floor((Date.now() - (this.startTime || Date.now())) / 1000)
        );

        if (jitsiApi && typeof jitsiApi.executeCommand === 'function') {
            try {
                jitsiApi.executeCommand('stopRecording', 'file');
            } catch { /* noop */ }
        }

        // Stop MediaRecorder and flush final chunk
        if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
            await new Promise((resolve) => {
                const safetyTimer = setTimeout(resolve, 3000);
                this.mediaRecorder.onstop = () => {
                    clearTimeout(safetyTimer);
                    resolve();
                };
                try {
                    this.mediaRecorder.stop();
                } catch {
                    clearTimeout(safetyTimer);
                    resolve();
                }
            });
        }

        const recorderMime = this.mediaRecorder?.mimeType || 'video/webm';
        this._cleanupResources();

        // Wait for any in-flight chunk uploads before finalizing
        await this.pendingChunkUploads.catch(() => {});

        // End live session cleanly on backend first (records ended status + triggers processing)
        let sessionEndResponse = null;
        try {
            const endRes = await liveSessionService.endSession(this.sessionId, {
                duration,
                awaitUpload: this.recordedChunks.length === 0
            });
            sessionEndResponse = endRes.data?.recording || null;
        } catch (endErr) {
            console.warn('[LiveSessionRecorder] endSession notice:', endErr.message);
        }

        // Upload consolidated blob with automatic client-side retry if chunks were captured
        if (this.recordedChunks.length > 0) {
            this.setStatus('uploading', 45);
            const cleanMime = String(recorderMime || 'video/webm').split(';')[0].trim() || 'video/webm';
            const blob = new Blob(this.recordedChunks, { type: cleanMime });

            let lastErr = null;
            for (let attempt = 1; attempt <= 2; attempt++) {
                try {
                    const formData = new FormData();
                    formData.append('recording', blob, `session-${this.sessionId}-${Date.now()}.webm`);
                    formData.append('duration', String(duration));
                    formData.append('title', this.options.sessionTitle || 'Live Class Recording');

                    const res = await liveSessionService.autoSaveRecording(this.sessionId, formData);
                    const savedRecording = res.data?.data?.recording || res.data?.data;
                    this.setStatus('published', 100);
                    return savedRecording;
                } catch (uploadErr) {
                    lastErr = uploadErr;
                    if (attempt < 2) {
                        await new Promise((r) => setTimeout(r, 1500));
                    }
                }
            }

            // If chunked stream already uploaded pieces to server, retry server finalization
            if (this.uploadedChunksCount > 0 && sessionEndResponse?._id) {
                try {
                    const retryRes = await liveSessionService.retryRecording(sessionEndResponse._id);
                    const rec = retryRes.data?.data;
                    if (rec?.status === 'published') {
                        this.setStatus('published', 100);
                        return rec;
                    }
                } catch { /* fallback to failed below */ }
            }

            console.error('[LiveSessionRecorder] Upload failed after retry:', lastErr);
            this._triggerLocalBackupDownload(blob);
            this.setStatus('failed', 0);
            throw lastErr;
        }

        if (sessionEndResponse) {
            const finalStatus = sessionEndResponse.status || 'processing';
            this.setStatus(finalStatus, finalStatus === 'published' ? 100 : 25);
            return sessionEndResponse;
        }

        this.setStatus('processing', 20);
        return null;
    }

    _triggerLocalBackupDownload(blob) {
        try {
            if (!blob || blob.size === 0 || typeof document === 'undefined') return;
            const safeTitle = String(this.options.sessionTitle || 'live-class')
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '')
                .slice(0, 40) || 'live-class';
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
            const filename = `emare-recording-${safeTitle}-${stamp}.webm`;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            setTimeout(() => {
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
            }, 2000);
        } catch {
            // Best-effort backup download only
        }
    }

    destroy() {
        this.stopped = true;
        this._cleanupResources();
    }
}

export class JitsiConferenceRecorder extends LiveSessionRecorder {}
export default LiveSessionRecorder;
