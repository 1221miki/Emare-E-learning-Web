import React, { useState, useEffect, useCallback } from 'react';
import { useTheme } from '../../context/ThemeContext';
import { liveSessionService } from '../../services/api';
import {
    onRecordingStatusChanged,
    offRecordingStatusChanged,
    onRecordingProgress,
    offRecordingProgress,
    onRecordingPublished,
    offRecordingPublished
} from '../../services/socket';
import RecordingStatusBadge from '../RecordingStatusBadge';
import RecordingPlayerModal from '../RecordingPlayerModal';
import {
    Film, Play, Trash2, RefreshCw, Eye, EyeOff, RotateCcw,
    BookOpen, User, CalendarDays, Clock, Search, AlertCircle
} from 'lucide-react';

const fmtDuration = (sec) => {
    if (!sec || sec <= 0) return '—';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const h = Math.floor(m / 60);
    if (h > 0) return `${h}h ${m % 60}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
};

export default function AdminRecordingsPanel() {
    const { colors: c } = useTheme();
    const [recordings, setRecordings] = useState([]);
    const [loading, setLoading] = useState(true);
    const [statusFilter, setStatusFilter] = useState('all');
    const [search, setSearch] = useState('');
    const [busyId, setBusyId] = useState(null);
    const [activeRecording, setActiveRecording] = useState(null);
    const [notice, setNotice] = useState(null);

    const flash = (type, text) => {
        setNotice({ type, text });
        setTimeout(() => setNotice(null), 4000);
    };

    const fetchRecordings = useCallback(async () => {
        setLoading(true);
        try {
            const res = await liveSessionService.getAllRecordings();
            setRecordings(res.data?.data || []);
        } catch {
            flash('error', 'Failed to load live recordings.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchRecordings();

        const handleLiveUpdate = (data) => {
            if (!data?.recordingId) {
                fetchRecordings();
                return;
            }
            setRecordings((prev) => {
                const exists = prev.some((r) => String(r._id) === String(data.recordingId));
                if (!exists) {
                    fetchRecordings();
                    return prev;
                }
                return prev.map((r) =>
                    String(r._id) === String(data.recordingId)
                        ? {
                              ...r,
                              status: data.status || r.status,
                              uploadProgress: typeof data.progress === 'number' ? data.progress : r.uploadProgress,
                              videoUrl: data.videoUrl || r.videoUrl,
                              thumbnailUrl: data.thumbnailUrl || r.thumbnailUrl,
                              isPublished: data.status === 'published' ? true : r.isPublished
                          }
                        : r
                );
            });
        };

        onRecordingStatusChanged(handleLiveUpdate);
        onRecordingProgress(handleLiveUpdate);
        onRecordingPublished(handleLiveUpdate);
        return () => {
            offRecordingStatusChanged(handleLiveUpdate);
            offRecordingProgress(handleLiveUpdate);
            offRecordingPublished(handleLiveUpdate);
        };
    }, [fetchRecordings]);

    const handleTogglePublish = async (rec) => {
        setBusyId(`${rec._id}_pub`);
        try {
            if (rec.isPublished) {
                const res = await liveSessionService.unpublishRecording(rec._id);
                setRecordings((prev) => prev.map((r) => (r._id === rec._id ? { ...r, ...res.data.data } : r)));
                flash('success', 'Recording unpublished.');
            } else {
                const res = await liveSessionService.publishRecording(rec._id);
                setRecordings((prev) => prev.map((r) => (r._id === rec._id ? { ...r, ...res.data.data } : r)));
                flash('success', 'Recording published to enrolled students.');
            }
        } catch (err) {
            flash('error', err.response?.data?.message || 'Failed to update publish state.');
        } finally {
            setBusyId(null);
        }
    };

    const handleRetry = async (rec) => {
        setBusyId(`${rec._id}_retry`);
        try {
            const res = await liveSessionService.retryRecording(rec._id);
            const updated = res.data?.data;
            if (updated) {
                setRecordings((prev) => prev.map((r) => (r._id === rec._id ? { ...r, ...updated } : r)));
            }
            flash('success', res.data?.message || 'Retry initiated.');
        } catch (err) {
            flash('error', err.response?.data?.message || 'Retry upload failed.');
        } finally {
            setBusyId(null);
        }
    };

    const handleDelete = async (rec) => {
        if (!window.confirm(`Permanently delete recording "${rec.title}"?`)) return;
        setBusyId(`${rec._id}_del`);
        try {
            await liveSessionService.deleteRecording(rec._id);
            setRecordings((prev) => prev.filter((r) => r._id !== rec._id));
            flash('success', 'Recording deleted.');
        } catch (err) {
            flash('error', err.response?.data?.message || 'Failed to delete recording.');
        } finally {
            setBusyId(null);
        }
    };

    const filtered = recordings.filter((r) => {
        const normalizedStatus = r.status === 'ready' || r.status === 'available' ? 'published' : r.status;
        if (statusFilter !== 'all' && normalizedStatus !== statusFilter) return false;
        if (search.trim()) {
            const q = search.trim().toLowerCase();
            return (
                String(r.title || '').toLowerCase().includes(q) ||
                String(r.recordingCode || '').toLowerCase().includes(q) ||
                String(r.course?.courseTitle || '').toLowerCase().includes(q) ||
                String(r.instructor?.fullName || '').toLowerCase().includes(q)
            );
        }
        return true;
    });

    const btn = (bg, color, border) => ({
        background: bg,
        color,
        border: border || 'none',
        borderRadius: '8px',
        padding: '7px 12px',
        fontWeight: '700',
        fontSize: '12px',
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        whiteSpace: 'nowrap'
    });

    return (
        <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px', marginBottom: '20px' }}>
                <div>
                    <h2 style={{ fontSize: '24px', fontWeight: '900', margin: '0 0 4px', color: c.text }}>Live Class Recordings</h2>
                    <p style={{ color: c.textMuted, margin: 0, fontSize: '14px' }}>
                        Monitor automatic live class recordings, upload statuses, publishing, and storage across all courses.
                    </p>
                </div>
                <button
                    onClick={fetchRecordings}
                    style={btn(c.bgCard, c.text, `1px solid ${c.border}`)}
                >
                    <RefreshCw size={13} /> Refresh
                </button>
            </div>

            {notice && (
                <div style={{
                    background: notice.type === 'success' ? 'rgba(34,197,94,0.12)' : 'rgba(239,68,68,0.12)',
                    border: `1px solid ${notice.type === 'success' ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)'}`,
                    color: notice.type === 'success' ? '#4ade80' : '#f87171',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    marginBottom: '16px',
                    fontSize: '13px',
                    fontWeight: '600'
                }}>
                    {notice.text}
                </div>
            )}

            {/* Filters */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '18px' }}>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {['all', 'recording', 'processing', 'uploading', 'published', 'failed'].map((st) => (
                        <button
                            key={st}
                            onClick={() => setStatusFilter(st)}
                            style={{
                                padding: '6px 14px',
                                borderRadius: '20px',
                                fontSize: '12px',
                                fontWeight: '700',
                                cursor: 'pointer',
                                border: `1px solid ${statusFilter === st ? '#22c55e' : c.border}`,
                                background: statusFilter === st ? 'rgba(34,197,94,0.14)' : 'transparent',
                                color: statusFilter === st ? '#22c55e' : c.textMuted,
                                textTransform: 'capitalize'
                            }}
                        >
                            {st}
                        </button>
                    ))}
                </div>
                <div style={{ position: 'relative', minWidth: '240px', flex: '0 1 320px' }}>
                    <Search size={14} color={c.textMuted} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
                    <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search recording, ID, course, instructor…"
                        style={{
                            width: '100%',
                            padding: '8px 12px 8px 34px',
                            borderRadius: '10px',
                            border: `1px solid ${c.border}`,
                            background: c.bgCard,
                            color: c.text,
                            fontSize: '13px',
                            outline: 'none',
                            boxSizing: 'border-box'
                        }}
                    />
                </div>
            </div>

            {loading ? (
                <div style={{ padding: '48px', textAlign: 'center', color: c.textMuted }}>Loading recordings…</div>
            ) : filtered.length === 0 ? (
                <div style={{ background: c.bgCard, border: `1px dashed ${c.border}`, borderRadius: '14px', padding: '56px 20px', textAlign: 'center' }}>
                    <Film size={44} color={c.border} style={{ marginBottom: '12px' }} />
                    <p style={{ color: c.textMuted, margin: 0 }}>No recordings match the selected filter.</p>
                </div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {filtered.map((rec) => (
                        <div key={rec._id} style={{ background: c.bgCard, border: `1px solid ${c.border}`, borderRadius: '14px', padding: '16px', display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' }}>
                            <div style={{ width: '120px', height: '72px', borderRadius: '10px', background: rec.thumbnailUrl ? `url(${rec.thumbnailUrl}) center/cover` : 'rgba(99,102,241,0.12)', border: `1px solid ${c.border}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, overflow: 'hidden' }}>
                                {!rec.thumbnailUrl && <Film size={24} color="#a5b4fc" />}
                            </div>

                            <div style={{ flex: 1, minWidth: '220px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' }}>
                                    <h3 style={{ margin: 0, color: c.text, fontSize: '15px', fontWeight: '800' }}>{rec.title}</h3>
                                    <RecordingStatusBadge status={rec.status} progress={rec.uploadProgress} isPublished={rec.isPublished} />
                                    {rec.recordingCode && (
                                        <span style={{ fontSize: '11px', fontFamily: 'monospace', color: c.textMuted, background: 'rgba(148,163,184,0.12)', padding: '2px 7px', borderRadius: '6px' }}>
                                            {rec.recordingCode}
                                        </span>
                                    )}
                                </div>

                                <div style={{ display: 'flex', gap: '14px', fontSize: '12px', color: c.textMuted, flexWrap: 'wrap' }}>
                                    {rec.course?.courseTitle && <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><BookOpen size={12} /> {rec.course.courseTitle}</span>}
                                    {rec.instructor?.fullName && <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><User size={12} /> {rec.instructor.fullName}</span>}
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><CalendarDays size={12} /> {new Date(rec.recordingStartTime || rec.createdAt).toLocaleDateString()}</span>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}><Clock size={12} /> {fmtDuration(rec.duration)}</span>
                                </div>

                                {rec.lastUploadError && (
                                    <div style={{ marginTop: '6px', color: '#f87171', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                                        <AlertCircle size={12} /> {rec.lastUploadError}
                                    </div>
                                )}
                            </div>

                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                                {Boolean(rec.videoUrl || rec.cloudUrl) && (
                                    <button
                                        onClick={() => setActiveRecording(rec)}
                                        style={btn('linear-gradient(135deg,#22c55e,#16a34a)', '#fff')}
                                    >
                                        <Play size={13} fill="#fff" /> Watch
                                    </button>
                                )}
                                {rec.status === 'failed' && (
                                    <button
                                        onClick={() => handleRetry(rec)}
                                        disabled={busyId === `${rec._id}_retry`}
                                        style={btn('rgba(59,130,246,0.14)', '#60a5fa', '1px solid rgba(59,130,246,0.35)')}
                                    >
                                        <RotateCcw size={13} /> {busyId === `${rec._id}_retry` ? 'Retrying…' : 'Retry Upload'}
                                    </button>
                                )}
                                {Boolean(rec.videoUrl || rec.cloudUrl) && (
                                    <button
                                        onClick={() => handleTogglePublish(rec)}
                                        disabled={busyId === `${rec._id}_pub`}
                                        style={btn(
                                            rec.isPublished ? 'rgba(245,158,11,0.12)' : 'rgba(34,197,94,0.12)',
                                            rec.isPublished ? '#f59e0b' : '#4ade80',
                                            `1px solid ${rec.isPublished ? 'rgba(245,158,11,0.35)' : 'rgba(34,197,94,0.35)'}`
                                        )}
                                    >
                                        {rec.isPublished ? <EyeOff size={13} /> : <Eye size={13} />}
                                        {rec.isPublished ? 'Unpublish' : 'Publish'}
                                    </button>
                                )}
                                <button
                                    onClick={() => handleDelete(rec)}
                                    disabled={busyId === `${rec._id}_del`}
                                    style={btn('transparent', '#f87171', '1px solid rgba(239,68,68,0.3)')}
                                >
                                    <Trash2 size={13} /> Delete
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {activeRecording && (
                <RecordingPlayerModal
                    recording={activeRecording}
                    onClose={() => setActiveRecording(null)}
                />
            )}
        </div>
    );
}
