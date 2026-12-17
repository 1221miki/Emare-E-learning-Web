import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useTheme } from '../../context/ThemeContext';
import { liveSessionService } from '../../services/api';
import {
    onRecordingStatusChanged,
    offRecordingStatusChanged,
    onRecordingProgress,
    offRecordingProgress,
    onRecordingPublished,
    offRecordingPublished,
    onRecordingUnpublished,
    offRecordingUnpublished,
    onRecordingDeleted,
    offRecordingDeleted
} from '../../services/socket';
import { LiveSessionRecorder } from '../../services/jitsiRecorderService';
import {
    Video, Plus, Play, Square, Link2, RadioTower,
    Clock, CalendarDays, User, CheckCircle, AlertCircle,
    Film, BookOpen, RefreshCw, Edit3, Trash2, Upload,
    Eye, EyeOff, RotateCcw
} from 'lucide-react';
import LiveSessionFormModal from './LiveSessionFormModal';
import RecordingPlayerModal from '../RecordingPlayerModal';
import JitsiMeetingModal from '../JitsiMeetingModal';
import RecordingManagementModal from './RecordingManagementModal';
import RecordingStatusBadge from '../RecordingStatusBadge';

const StatusBadge = ({ status }) => {
    const { theme } = useTheme();
    const isDark = theme === 'dark';
    const s = {
        upcoming:  { bg: isDark ? 'rgba(34,197,94,0.15)' : 'rgba(21,128,61,0.12)',  color: isDark ? '#4ade80' : '#15803d', label: 'Upcoming' },
        live:      { bg: 'rgba(239,68,68,0.15)',   color: isDark ? '#f87171' : '#b91c1c', label: '🔴 LIVE NOW' },
        ended:     { bg: 'rgba(100,116,139,0.15)', color: isDark ? '#94a3b8' : '#475569', label: 'Ended' },
        cancelled: { bg: 'rgba(239,68,68,0.15)',   color: isDark ? '#ef4444' : '#b91c1c', label: 'Cancelled' },
    }[status] || { bg: isDark ? 'rgba(34,197,94,0.15)' : 'rgba(21,128,61,0.12)', color: isDark ? '#4ade80' : '#15803d', label: 'Upcoming' };

    return (
        <span style={{
            background: s.bg, color: s.color,
            padding: '3px 10px', borderRadius: '20px',
            fontSize: '11px', fontWeight: '800',
            textTransform: 'uppercase', whiteSpace: 'nowrap',
            display: 'inline-flex', alignItems: 'center', gap: '3px'
        }}>
            {s.label}
        </span>
    );
};

const fmtDur = (sec) => {
    if (!sec || sec <= 0) return '—';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const h = Math.floor(m / 60);
    if (h > 0) return `${h}h ${m % 60}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
};

const fmtTimer = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

// ── Main component ─────────────────────────────────────────
export default function InstructorLiveSessions({ courses = [] }) {
    const { theme, colors: c } = useTheme();
    const isDark = theme === 'dark';
    const externalRecorderRef = useRef(null);

    const [sessions,      setSessions]      = useState([]);
    const [recordings,    setRecordings]    = useState([]);
    const [loading,       setLoading]       = useState(true);
    const [activeTab,     setActiveTab]     = useState('sessions');
    const [liveFilter,    setLiveFilter]    = useState('all');
    const [showForm,      setShowForm]      = useState(false);
    const [editingSession, setEditingSession] = useState(null);
    const [actionMsg,     setActionMsg]     = useState(null);
    const [processingId,  setProcessingId]  = useState(null);
    const [activeRecording, setActiveRecording] = useState(null);
    const [activeMeeting, setActiveMeeting] = useState(null);
    const [recordingModal, setRecordingModal] = useState({ show: false, session: null, recording: null });
    const [extRecState, setExtRecState] = useState({ sessionId: null, title: '', status: null, seconds: 0 });

    const flash = (type, text) => {
        setActionMsg({ type, text });
        setTimeout(() => setActionMsg(null), 4000);
    };

    // ── Fetch ──────────────────────────────────────────────
    const fetchData = useCallback(async () => {
        setLoading(true);
        try {
            const [sessRes, recRes] = await Promise.all([
                liveSessionService.getInstructorSessions(),
                liveSessionService.getInstructorRecordings(),
            ]);
            setSessions(sessRes.data?.data || []);
            setRecordings(recRes.data?.data || []);
        } catch {
            flash('error', 'Failed to load sessions.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { fetchData(); }, [fetchData]);

    useEffect(() => {
        const handleRecUpdate = (data) => {
            if (!data) return;
            if (data.sessionId) {
                setSessions(prev => prev.map(s =>
                    String(s._id) === String(data.sessionId)
                        ? { ...s, recordingStatus: data.status || s.recordingStatus }
                        : s
                ));
            }
            if (data.recordingId) {
                setRecordings(prev => {
                    const exists = prev.some(r => String(r._id) === String(data.recordingId));
                    if (!exists) {
                        liveSessionService.getInstructorRecordings()
                            .then(r => setRecordings(r.data?.data || []))
                            .catch(() => {});
                        return prev;
                    }
                    return prev.map(r =>
                        String(r._id) === String(data.recordingId)
                            ? {
                                  ...r,
                                  status: data.status || r.status,
                                  uploadProgress: typeof data.progress === 'number' ? data.progress : r.uploadProgress,
                                  videoUrl: data.videoUrl || r.videoUrl,
                                  thumbnailUrl: data.thumbnailUrl || r.thumbnailUrl,
                                  duration: data.duration || r.duration,
                                  isPublished: data.status === 'published' ? true : r.isPublished
                              }
                            : r
                    );
                });
            }
        };

        const handleUnpublished = (data) => {
            if (data?.recordingId) {
                setRecordings(prev => prev.map(r => String(r._id) === String(data.recordingId) ? { ...r, isPublished: false } : r));
            }
        };

        const handleDeleted = (data) => {
            if (data?.recordingId) {
                setRecordings(prev => prev.filter(r => String(r._id) !== String(data.recordingId)));
            }
        };

        onRecordingStatusChanged(handleRecUpdate);
        onRecordingProgress(handleRecUpdate);
        onRecordingPublished(handleRecUpdate);
        onRecordingUnpublished(handleUnpublished);
        onRecordingDeleted(handleDeleted);

        return () => {
            offRecordingStatusChanged(handleRecUpdate);
            offRecordingProgress(handleRecUpdate);
            offRecordingPublished(handleRecUpdate);
            offRecordingUnpublished(handleUnpublished);
            offRecordingDeleted(handleDeleted);
        };
    }, []);

    // ── Actions ────────────────────────────────────────────
    const handleStart = async (session) => {
        if (!window.confirm(`Start "${session.title}" now? Automatic recording will begin and enrolled students will be notified.`)) return;
        setProcessingId(session._id + '_start');
        try {
            const res = await liveSessionService.startSession(session._id);
            const startedSession = res.data.data;
            const autoRec = res.data.recording;
            setSessions(prev => prev.map(s => s._id === session._id ? startedSession : s));
            if (autoRec) {
                setRecordings(prev => [autoRec, ...prev.filter(r => r._id !== autoRec._id)]);
            }
            flash('success', 'Session started & automatic recording is active — students notified.');

            const isJitsi = /meet\.jit\.si/i.test(session.meetingLink || '');
            if (session.meetingLink && isJitsi) {
                setActiveMeeting({ url: session.meetingLink, session: startedSession });
            } else {
                // Non-Jitsi (Zoom / Google Meet / Custom): open meeting tab + auto-capture screen/audio
                if (session.meetingLink) {
                    window.open(session.meetingLink, '_blank', 'noopener,noreferrer');
                }
                const recorder = new LiveSessionRecorder(session._id, {
                    enableMediaCapture: true,
                    preferDisplayCapture: true,
                    sessionTitle: session.title,
                    onStatusChange: (status) => setExtRecState(prev => ({ ...prev, sessionId: session._id, title: session.title, status })),
                    onTimerTick: (seconds) => setExtRecState(prev => ({ ...prev, seconds }))
                });
                externalRecorderRef.current = recorder;
                await recorder.start().catch(() => {});
                setExtRecState({ sessionId: session._id, title: session.title, status: 'recording', seconds: 0 });
            }
        } catch (err) {
            flash('error', err.response?.data?.message || 'Failed to start session.');
        } finally { setProcessingId(null); }
    };

    const handleEnd = async (session) => {
        if (!window.confirm(`End "${session.title}" and automatically save & publish the recording?`)) return;
        setProcessingId(session._id + '_end');
        try {
            if (externalRecorderRef.current && String(externalRecorderRef.current.sessionId) === String(session._id)) {
                await externalRecorderRef.current.stop();
                externalRecorderRef.current = null;
                setExtRecState({ sessionId: null, title: '', status: null, seconds: 0 });
            } else {
                const res = await liveSessionService.endSession(session._id);
                const updatedSession = res.data.data;
                const newRecording = res.data.recording;
                setSessions(prev => prev.map(s => s._id === session._id ? updatedSession : s));
                if (newRecording) {
                    setRecordings(prev => {
                        const exists = prev.find(r => r._id === newRecording._id);
                        return exists ? prev.map(r => r._id === newRecording._id ? newRecording : r) : [newRecording, ...prev];
                    });
                }
            }
            flash('success', 'Session ended — recording is uploading automatically.');
            liveSessionService.getInstructorSessions().then(r => setSessions(r.data?.data || [])).catch(() => {});
            liveSessionService.getInstructorRecordings().then(r => setRecordings(r.data?.data || [])).catch(() => {});
        } catch (err) {
            flash('error', err.response?.data?.message || 'Failed to end session.');
        } finally { setProcessingId(null); }
    };

    const handleTogglePublishRecording = async (rec) => {
        setProcessingId(rec._id + '_pub');
        try {
            if (rec.isPublished) {
                const res = await liveSessionService.unpublishRecording(rec._id);
                setRecordings(prev => prev.map(r => r._id === rec._id ? { ...r, ...res.data.data } : r));
                flash('success', 'Recording unpublished.');
            } else {
                const res = await liveSessionService.publishRecording(rec._id);
                setRecordings(prev => prev.map(r => r._id === rec._id ? { ...r, ...res.data.data } : r));
                flash('success', 'Recording published to enrolled students.');
            }
        } catch (err) {
            flash('error', err.response?.data?.message || 'Failed to update publish status.');
        } finally { setProcessingId(null); }
    };

    const handleRetryRecording = async (rec) => {
        setProcessingId(rec._id + '_retry');
        try {
            const res = await liveSessionService.retryRecording(rec._id);
            const updated = res.data?.data;
            if (updated) {
                setRecordings(prev => prev.map(r => r._id === rec._id ? { ...r, ...updated } : r));
            }
            flash('success', res.data?.message || 'Retry complete.');
        } catch (err) {
            flash('error', err.response?.data?.message || 'Retry failed.');
        } finally { setProcessingId(null); }
    };

    const handleDelete = async (session) => {
        if (!window.confirm(`Permanently delete "${session.title}"?`)) return;
        setProcessingId(session._id + '_del');
        try {
            await liveSessionService.deleteSession(session._id);
            setSessions(prev => prev.filter(s => s._id !== session._id));
            flash('success', 'Session deleted.');
        } catch (err) {
            flash('error', err.response?.data?.message || 'Failed to delete.');
        } finally { setProcessingId(null); }
    };

    const handleDeleteRecording = async (rec) => {
        if (!window.confirm(`Delete recording "${rec.title}"?`)) return;
        setProcessingId(rec._id + '_del');
        try {
            await liveSessionService.deleteRecording(rec._id);
            setRecordings(prev => prev.filter(r => r._id !== rec._id));
            flash('success', 'Recording deleted.');
        } catch (err) {
            flash('error', err.response?.data?.message || 'Failed to delete recording.');
        } finally { setProcessingId(null); }
    };

    const openRecordingModal = (session, recording = null) => {
        setRecordingModal({ show: true, session, recording });
    };

    const handleRecordingModalSuccess = () => {
        setRecordingModal({ show: false, session: null, recording: null });
        // Refresh both sessions and recordings
        liveSessionService.getInstructorSessions()
            .then(r => setSessions(r.data?.data || []))
            .catch(() => {});
        liveSessionService.getInstructorRecordings()
            .then(r => setRecordings(r.data?.data || []))
            .catch(() => {});
    };

    const handleRecordingModalClose = () => {
        setRecordingModal({ show: false, session: null, recording: null });
    };

    // ── Form callbacks ─────────────────────────────────────
    const handleFormSuccess = (newSession, isEdit) => {
        if (isEdit) {
            setSessions(prev => prev.map(s => s._id === newSession._id ? newSession : s));
            flash('success', 'Session updated.');
        } else {
            setSessions(prev => [newSession, ...prev]);
            flash('success', 'Live session created — enrolled students have been notified.');
        }
        setShowForm(false);
        setEditingSession(null);
    };

    // ── Filtered sessions ──────────────────────────────────
    const filtered = sessions
        .filter(s => liveFilter === 'all' || s.status === liveFilter)
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    // ── Styles ─────────────────────────────────────────────
    const card = { background: c.bgCard, border: `1px solid ${c.border}`, borderRadius: '14px', padding: '20px' };
    const btn  = (bg, color) => ({ background: bg, color, border: 'none', borderRadius: '8px', padding: '7px 13px', fontWeight: '700', fontSize: '12px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' });
    const primaryBtn = btn('linear-gradient(135deg,#16a34a,#15803d)', '#fff');
    const dangerBtn  = btn('rgba(239,68,68,0.12)', '#f87171');

    return (
        <div>
            {/* ── Header ────────────────────────────────────── */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '24px', flexWrap: 'wrap', gap: '12px' }}>
                <div>
                    <h2 style={{ color: c.text, fontSize: '22px', fontWeight: '800', margin: '0 0 4px' }}>Live Classes</h2>
                    <p style={{ color: c.textMuted, fontSize: '14px', margin: 0 }}>
                        Create sessions, start/end meetings. Recordings appear automatically for students when you end the meeting.
                    </p>
                </div>
                <div style={{ display: 'flex', gap: '10px' }}>
                    <button onClick={fetchData} style={{ ...btn('transparent', c.textMuted), border: `1px solid ${c.border}` }}>
                        <RefreshCw size={14} /> Refresh
                    </button>
                    <button onClick={() => { setEditingSession(null); setShowForm(true); }} style={primaryBtn}>
                        <Plus size={15} /> Create Live Session
                    </button>
                </div>
            </div>

            {/* ── Active External Recording Banner ──────────── */}
            {extRecState.sessionId && (
                <div style={{ padding: '12px 16px', borderRadius: '12px', marginBottom: '18px', background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <RecordingStatusBadge status={extRecState.status || 'recording'} />
                        <span style={{ color: c.text, fontWeight: '700', fontSize: '13px' }}>{extRecState.title}</span>
                        <span style={{ color: '#f87171', fontFamily: 'monospace', fontWeight: '800', fontSize: '13px' }}>
                            {fmtTimer(extRecState.seconds)}
                        </span>
                    </div>
                    <button
                        onClick={() => {
                            const s = sessions.find(item => item._id === extRecState.sessionId);
                            if (s) handleEnd(s);
                        }}
                        style={{ ...dangerBtn, background: 'linear-gradient(135deg,#ef4444,#dc2626)', color: '#fff', padding: '7px 14px' }}
                    >
                        <Square size={12} fill="#fff" /> End Class & Save Recording
                    </button>
                </div>
            )}

            {/* ── Feedback banner ───────────────────────────── */}
            {actionMsg && (
                <div style={{ padding: '12px 16px', borderRadius: '10px', marginBottom: '20px', fontWeight: '600', fontSize: '14px', display: 'flex', alignItems: 'center', gap: '8px', background: actionMsg.type === 'success' ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)', color: actionMsg.type === 'success' ? '#4ade80' : '#f87171', border: `1px solid ${actionMsg.type === 'success' ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)'}` }}>
                    {actionMsg.type === 'success' ? <CheckCircle size={16} /> : <AlertCircle size={16} />}
                    {actionMsg.text}
                </div>
            )}

            {/* ── Sub-tabs ──────────────────────────────────── */}
            <div style={{ display: 'flex', gap: '0', marginBottom: '24px', borderBottom: `1px solid ${c.border}` }}>
                {[
                    { key: 'sessions',   label: 'Sessions',   icon: <RadioTower size={15} />, count: sessions.length },
                    { key: 'recordings', label: 'Recordings', icon: <Film size={15} />,       count: recordings.length },
                ].map(tab => (
                    <button key={tab.key} onClick={() => setActiveTab(tab.key)} style={{ background: 'transparent', border: 'none', borderBottom: activeTab === tab.key ? '2px solid #22c55e' : '2px solid transparent', color: activeTab === tab.key ? '#22c55e' : c.textMuted, padding: '8px 16px', fontWeight: '700', fontSize: '14px', cursor: 'pointer', marginBottom: '-1px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        {tab.icon} {tab.label}
                        <span style={{ background: activeTab === tab.key ? 'rgba(34,197,94,0.2)' : c.border, color: activeTab === tab.key ? '#22c55e' : c.textMuted, borderRadius: '20px', padding: '1px 8px', fontSize: '11px' }}>{tab.count}</span>
                    </button>
                ))}
            </div>

            {/* ════════════════════════════════════════════════ */}
            {/* SESSIONS TAB                                    */}
            {/* ════════════════════════════════════════════════ */}
            {activeTab === 'sessions' && (
                <div>
                    {/* Filter pills */}
                    <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
                        {['all', 'upcoming', 'live', 'ended'].map(f => (
                            <button key={f} onClick={() => setLiveFilter(f)} style={{ padding: '6px 16px', borderRadius: '20px', fontSize: '12px', fontWeight: '700', cursor: 'pointer', border: `1px solid ${liveFilter === f ? '#22c55e' : c.border}`, background: liveFilter === f ? 'rgba(34,197,94,0.15)' : 'transparent', color: liveFilter === f ? '#22c55e' : c.textMuted }}>
                                {f === 'all' ? 'All' : f === 'live' ? '🔴 Live Now' : f.charAt(0).toUpperCase() + f.slice(1)}
                                {f !== 'all' && <span style={{ marginLeft: '5px', opacity: 0.7 }}>({sessions.filter(s => s.status === f).length})</span>}
                            </button>
                        ))}
                    </div>

                    {loading ? (
                        <div style={{ textAlign: 'center', padding: '60px', color: c.textMuted }}>Loading…</div>
                    ) : filtered.length === 0 ? (
                        <div style={{ textAlign: 'center', padding: '60px 20px', ...card, border: `1px dashed ${c.border}` }}>
                            <RadioTower size={48} color={c.border} style={{ marginBottom: '16px' }} />
                            <p style={{ color: c.textMuted, margin: '0 0 16px' }}>No sessions yet.</p>
                            <button onClick={() => setShowForm(true)} style={primaryBtn}><Plus size={14} /> Create Session</button>
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                            {filtered.map(session => {
                                const isLive     = session.status === 'live';
                                const isUpcoming = session.status === 'upcoming';
                                const isEnded    = session.status === 'ended';
                                const busy       = sfx => processingId === session._id + sfx;
                                const startDate  = new Date(session.startTime);
                                const rec        = recordings.find(r => r.liveSession === session._id || r.liveSession?._id === session._id);

                                return (
                                    <div key={session._id} style={{ ...card, borderLeft: `4px solid ${isLive ? '#ef4444' : isUpcoming ? '#22c55e' : c.border}`, position: 'relative' }}>
                                        {/* LIVE badge */}
                                        {isLive && (
                                            <div style={{ position: 'absolute', top: '14px', right: '14px', display: 'flex', alignItems: 'center', gap: '6px', background: 'rgba(239,68,68,0.15)', padding: '4px 12px', borderRadius: '20px', border: '1px solid rgba(239,68,68,0.4)' }}>
                                                <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#ef4444', animation: 'ilsPulse 1.2s infinite' }} />
                                                <span style={{ color: '#ef4444', fontSize: '11px', fontWeight: '800' }}>LIVE NOW</span>
                                            </div>
                                        )}

                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '16px', flexWrap: 'wrap' }}>
                                            {/* Info */}
                                            <div style={{ flex: 1, minWidth: '240px' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
                                                    <h3 style={{ color: c.text, fontSize: '16px', fontWeight: '800', margin: 0 }}>{session.title}</h3>
                                                    <StatusBadge status={session.status} />
                                                    {(isLive || session.recordingStatus === 'recording') && (
                                                        <RecordingStatusBadge status="recording" />
                                                    )}
                                                    {isEnded && rec && (
                                                        <RecordingStatusBadge status={rec.status} progress={rec.uploadProgress} isPublished={rec.isPublished} />
                                                    )}
                                                </div>
                                                {session.description && <p style={{ color: c.textMuted, fontSize: '13px', margin: '0 0 8px', lineHeight: 1.5 }}>{session.description}</p>}
                                                <div style={{ display: 'flex', gap: '14px', fontSize: '12px', color: c.textMuted, flexWrap: 'wrap' }}>
                                                    <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}><BookOpen size={12} />{session.courseRef?.courseTitle || '—'}</span>
                                                    <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}><CalendarDays size={12} />{startDate.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                                                    <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}><Clock size={12} />{startDate.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}{session.durationMinutes ? ` · ${session.durationMinutes} min` : ''}</span>
                                                    <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}><User size={12} />{session.attendance?.length || 0} attended</span>
                                                </div>
                                            </div>

                                            {/* Actions */}
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-end', flexShrink: 0 }}>
                                                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                                    {isUpcoming && (
                                                        <button onClick={() => handleStart(session)} disabled={busy('_start')} style={{ ...primaryBtn, background: 'linear-gradient(135deg,#22c55e,#16a34a)', opacity: busy('_start') ? 0.6 : 1 }}>
                                                            <Play size={14} /> {busy('_start') ? 'Starting…' : 'Start Meeting'}
                                                        </button>
                                                    )}
{isLive && (
                                                            <>
                                                                {session.meetingLink && (
                                                                    <a href={session.meetingLink} target="_blank" rel="noopener noreferrer" style={{ ...btn('rgba(34,197,94,0.15)', '#4ade80'), border: '1px solid rgba(34,197,94,0.4)', textDecoration: 'none' }}>
                                                                        <Link2 size={13} /> Open Meeting
                                                                    </a>
                                                                )}
                                                                <button onClick={() => handleEnd(session)} disabled={busy('_end')} style={{ ...dangerBtn, border: '1px solid rgba(239,68,68,0.35)' }}>
                                                                    <Square size={13} fill="#f87171" /> {busy('_end') ? 'Ending…' : 'End Meeting'}
                                                                </button>
                                                            </>
                                                        )}
                                                        {isEnded && !(rec?.isPublished && rec?.videoUrl) && (
                                                            <button onClick={() => openRecordingModal(session, rec)} disabled={busy('_upload')} style={{ ...btn('linear-gradient(135deg,#6366f1,#4f46e5)', '#fff'), fontSize: '11px', padding: '5px 12px' }}>
                                                                <Upload size={12} /> {busy('_upload') ? 'Uploading…' : 'Upload Recording'}
                                                            </button>
                                                        )}
                                                </div>

                                                {/* Edit / Delete */}
                                                <div style={{ display: 'flex', gap: '6px' }}>
                                                    {isUpcoming && (
                                                        <button onClick={() => { setEditingSession(session); setShowForm(true); }} style={{ ...btn('transparent', c.textMuted), border: `1px solid ${c.border}`, fontSize: '11px', padding: '5px 10px' }}>
                                                            <Edit3 size={12} /> Edit
                                                        </button>
                                                    )}
                                                    <button onClick={() => handleDelete(session)} disabled={busy('_del')} style={{ ...btn('transparent', '#f87171'), border: '1px solid rgba(239,68,68,0.25)', fontSize: '11px', padding: '5px 10px' }}>
                                                        <Trash2 size={12} /> {busy('_del') ? '…' : 'Delete'}
                                                    </button>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Ended: recording status */}
                                        {isEnded && rec?.isPublished && rec?.videoUrl && (
                                            <div style={{ marginTop: '12px', padding: '10px 14px', background: isDark ? 'rgba(34,197,94,0.07)' : 'rgba(21,128,61,0.08)', borderRadius: '8px', border: `1px solid ${isDark ? 'rgba(34,197,94,0.2)' : 'rgba(21,128,61,0.25)'}`, display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                <Film size={14} color={isDark ? '#4ade80' : '#15803d'} />
                                                <span style={{ color: isDark ? '#4ade80' : '#15803d', fontSize: '13px', fontWeight: '700' }}>
                                                    Recording is live — students can watch it now
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            {/* ════════════════════════════════════════════════ */}
            {/* RECORDINGS TAB                                  */}
            {/* ════════════════════════════════════════════════ */}
            {activeTab === 'recordings' && (
                <div>
                    {loading ? (
                        <div style={{ textAlign: 'center', padding: '60px', color: c.textMuted }}>Loading…</div>
                    ) : recordings.length === 0 ? (
                        <div style={{ textAlign: 'center', padding: '60px 20px', ...card, border: `1px dashed ${c.border}` }}>
                            <Film size={48} color={c.border} style={{ marginBottom: '16px' }} />
                            <p style={{ color: c.textMuted, margin: '0 0 8px' }}>No recordings yet.</p>
                            <p style={{ color: c.textMuted, fontSize: '13px', margin: 0 }}>Recordings appear automatically when you end a live session.</p>
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                            {recordings.map(rec => (
                                <div key={rec._id} style={{ ...card, display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' }}>
                                    {/* Thumbnail */}
                                    <div style={{ width: '110px', height: '66px', borderRadius: '8px', background: rec.thumbnailUrl ? `url(${rec.thumbnailUrl}) center/cover` : 'rgba(99,102,241,0.12)', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', border: `1px solid ${c.border}` }}>
                                        {!rec.thumbnailUrl && <Film size={22} color="#a5b4fc" />}
                                    </div>

                                    {/* Info */}
                                    <div style={{ flex: 1, minWidth: '200px' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '5px', flexWrap: 'wrap' }}>
                                            <h3 style={{ color: c.text, fontSize: '14px', fontWeight: '700', margin: 0 }}>{rec.title}</h3>
                                            <RecordingStatusBadge
                                                status={rec.status || (rec.videoUrl ? 'published' : 'processing')}
                                                progress={rec.uploadProgress}
                                                isPublished={rec.isPublished}
                                            />
                                            {rec.recordingCode && (
                                                <span style={{ fontSize: '11px', fontFamily: 'monospace', color: c.textMuted, background: 'rgba(148,163,184,0.12)', padding: '2px 7px', borderRadius: '6px' }}>
                                                    {rec.recordingCode}
                                                </span>
                                            )}
                                        </div>
                                        <div style={{ display: 'flex', gap: '12px', fontSize: '12px', color: c.textMuted, flexWrap: 'wrap' }}>
                                            {rec.course?.courseTitle && <span><BookOpen size={11} style={{ marginRight: 3 }} />{rec.course.courseTitle}</span>}
                                            {rec.liveSession?.title && <span><RadioTower size={11} style={{ marginRight: 3 }} />{rec.liveSession.title}</span>}
                                            <span><CalendarDays size={11} style={{ marginRight: 3 }} />{new Date(rec.recordingStartTime || rec.createdAt).toLocaleDateString()}</span>
                                            <span><Clock size={11} style={{ marginRight: 3 }} />{fmtDur(rec.duration)}</span>
                                        </div>
                                        {['processing', 'uploading'].includes(rec.status) && typeof rec.uploadProgress === 'number' && (
                                            <div style={{ marginTop: '8px', maxWidth: '280px' }}>
                                                <div style={{ height: '5px', borderRadius: '4px', background: c.border, overflow: 'hidden' }}>
                                                    <div style={{ height: '100%', width: `${rec.uploadProgress}%`, background: 'linear-gradient(90deg,#3b82f6,#22c55e)', transition: 'width 0.3s ease' }} />
                                                </div>
                                            </div>
                                        )}
                                        {rec.lastUploadError && (
                                            <div style={{ marginTop: '5px', color: '#f87171', fontSize: '11px' }}>{rec.lastUploadError}</div>
                                        )}
                                    </div>

                                    {/* Actions: Play, Publish/Unpublish, Retry, Edit/Upload, Delete */}
                                    <div style={{ display: 'flex', gap: '8px', flexShrink: 0, alignItems: 'center', flexWrap: 'wrap' }}>
                                        {Boolean(rec.videoUrl || rec.cloudUrl) && (
                                            <button
                                                onClick={() => setActiveRecording(rec)}
                                                style={{ background: 'linear-gradient(135deg,#22c55e,#16a34a)', color: '#fff', border: 'none', borderRadius: '8px', padding: '8px 14px', fontWeight: '800', fontSize: '12px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap', boxShadow: '0 3px 10px rgba(34,197,94,0.3)' }}
                                            >
                                                <Play size={13} fill="#fff" /> Watch
                                            </button>
                                        )}
                                        {rec.status === 'failed' && (
                                            <button
                                                onClick={() => handleRetryRecording(rec)}
                                                disabled={processingId === rec._id + '_retry'}
                                                style={{ ...btn('rgba(59,130,246,0.14)', '#60a5fa'), border: '1px solid rgba(59,130,246,0.35)', fontSize: '11px', padding: '7px 11px' }}
                                            >
                                                <RotateCcw size={12} /> {processingId === rec._id + '_retry' ? 'Retrying…' : 'Retry'}
                                            </button>
                                        )}
                                        {Boolean(rec.videoUrl || rec.cloudUrl) && (
                                            <button
                                                onClick={() => handleTogglePublishRecording(rec)}
                                                disabled={processingId === rec._id + '_pub'}
                                                style={{
                                                    ...btn(rec.isPublished ? 'rgba(245,158,11,0.12)' : 'rgba(34,197,94,0.12)', rec.isPublished ? '#f59e0b' : '#4ade80'),
                                                    border: `1px solid ${rec.isPublished ? 'rgba(245,158,11,0.35)' : 'rgba(34,197,94,0.35)'}`,
                                                    fontSize: '11px', padding: '7px 11px'
                                                }}
                                            >
                                                {rec.isPublished ? <EyeOff size={12} /> : <Eye size={12} />}
                                                {rec.isPublished ? 'Unpublish' : 'Publish'}
                                            </button>
                                        )}
                                        <button
                                            onClick={() => openRecordingModal(rec.liveSession || null, rec)}
                                            style={{ ...btn('transparent', c.textMuted), border: `1px solid ${c.border}`, fontSize: '11px', padding: '7px 11px' }}
                                            title="Upload file or edit details"
                                        >
                                            <Upload size={12} /> {rec.videoUrl ? 'Edit' : 'Upload'}
                                        </button>
                                        <button onClick={() => handleDeleteRecording(rec)} disabled={processingId === rec._id + '_del'} style={{ ...btn('transparent', '#f87171'), border: '1px solid rgba(239,68,68,0.25)', fontSize: '11px', padding: '7px 11px' }}>
                                            <Trash2 size={12} /> {processingId === rec._id + '_del' ? '…' : 'Delete'}
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* ── Create / edit session modal ────────────────── */}
            {showForm && (
                <LiveSessionFormModal
                    courses={courses}
                    session={editingSession}
                    onSuccess={handleFormSuccess}
                    onClose={() => { setShowForm(false); setEditingSession(null); }}
                />
            )}

            <style>{`@keyframes ilsPulse{0%,100%{opacity:1}50%{opacity:.4}}`}</style>

            {/* Recording Player Modal */}
            {activeRecording && (
                <RecordingPlayerModal
                    recording={activeRecording}
                    onClose={() => setActiveRecording(null)}
                />
            )}

            {/* Jitsi Meeting Modal */}
            {activeMeeting && (
                <JitsiMeetingModal
                    meetingUrl={typeof activeMeeting === 'string' ? activeMeeting : activeMeeting.url}
                    session={typeof activeMeeting === 'object' ? activeMeeting.session : null}
                    isInstructor={true}
                    onRecordingComplete={() => fetchData()}
                    onClose={() => {
                        setActiveMeeting(null);
                        fetchData();
                    }}
                />
            )}

            {/* Recording Upload/Manage Modal */}
            {recordingModal.show && (
                <RecordingManagementModal
                    session={recordingModal.session}
                    recording={recordingModal.recording}
                    onSuccess={handleRecordingModalSuccess}
                    onClose={handleRecordingModalClose}
                />
            )}
        </div>
    );
}
