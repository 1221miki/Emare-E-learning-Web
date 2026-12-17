import React, { useState, useEffect, useCallback } from 'react';
import { Film, Play, CalendarDays, Clock, User } from 'lucide-react';
import { liveSessionService } from '../../services/api';
import {
    joinCourseRoom,
    onRecordingPublished,
    offRecordingPublished,
    onRecordingUnpublished,
    offRecordingUnpublished,
    onRecordingDeleted,
    offRecordingDeleted
} from '../../services/socket';
import RecordingPlayerModal from '../RecordingPlayerModal';
import RecordingStatusBadge from '../RecordingStatusBadge';

const fmtDate = (d) =>
    d ? new Date(d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '—';

const fmtDur = (sec) => {
    if (!sec || sec <= 0) return '—';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const h = Math.floor(m / 60);
    if (h > 0) return `${h}h ${m % 60}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
};

/**
 * RecordedLiveClasses
 * Displays published live class recordings for enrolled students on a course page.
 */
export default function RecordedLiveClasses({ courseId, isEnrolled = false, colors = {} }) {
    const [recordings, setRecordings] = useState([]);
    const [loading, setLoading] = useState(false);
    const [activeRecording, setActiveRecording] = useState(null);

    const text = colors.text || '#f1f5f9';
    const textMuted = colors.textMuted || '#94a3b8';
    const bgCard = colors.bgCard || '#111827';
    const border = colors.border || 'rgba(148,163,184,0.2)';

    const fetchCourseRecordings = useCallback(async () => {
        if (!courseId || !isEnrolled) return;
        setLoading(true);
        try {
            const res = await liveSessionService.getRecordingsByCourse(courseId);
            setRecordings(res.data?.data || []);
        } catch {
            setRecordings([]);
        } finally {
            setLoading(false);
        }
    }, [courseId, isEnrolled]);

    useEffect(() => {
        if (!courseId || !isEnrolled) return;
        fetchCourseRecordings();
        joinCourseRoom(courseId);

        const refreshIfCourse = (data) => {
            if (!data?.courseId || String(data.courseId) === String(courseId)) {
                fetchCourseRecordings();
            }
        };

        onRecordingPublished(refreshIfCourse);
        onRecordingUnpublished(refreshIfCourse);
        onRecordingDeleted(refreshIfCourse);
        return () => {
            offRecordingPublished(refreshIfCourse);
            offRecordingUnpublished(refreshIfCourse);
            offRecordingDeleted(refreshIfCourse);
        };
    }, [courseId, isEnrolled, fetchCourseRecordings]);

    if (!isEnrolled) return null;

    return (
        <section style={{ marginBottom: '40px' }} aria-label="Recorded Live Classes">
            <h2 style={{ color: text, fontSize: '22px', fontWeight: '800', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <Film size={22} style={{ color: '#6366f1' }} /> Recorded Live Classes
            </h2>

            {loading ? (
                <div style={{ padding: '28px', textAlign: 'center', color: textMuted, background: bgCard, border: `1px solid ${border}`, borderRadius: '12px' }}>
                    Loading recorded live classes…
                </div>
            ) : recordings.length === 0 ? (
                <div style={{ padding: '28px 20px', textAlign: 'center', color: textMuted, background: bgCard, border: `1px dashed ${border}`, borderRadius: '12px', fontSize: '14px' }}>
                    No recorded live classes published for this course yet.
                </div>
            ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: '16px' }}>
                    {recordings.map((rec) => (
                        <div
                            key={rec._id}
                            style={{
                                background: bgCard,
                                border: `1px solid ${border}`,
                                borderRadius: '14px',
                                overflow: 'hidden',
                                display: 'flex',
                                flexDirection: 'column',
                                justifyContent: 'space-between'
                            }}
                        >
                            {/* Thumbnail */}
                            <div
                                onClick={() => setActiveRecording(rec)}
                                style={{
                                    height: '150px',
                                    background: rec.thumbnailUrl ? `url(${rec.thumbnailUrl}) center/cover` : 'linear-gradient(135deg, rgba(99,102,241,0.2), rgba(34,197,94,0.12))',
                                    position: 'relative',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    borderBottom: `1px solid ${border}`
                                }}
                            >
                                {!rec.thumbnailUrl && <Film size={36} color="#a5b4fc" />}
                                <div style={{
                                    position: 'absolute',
                                    inset: 0,
                                    background: 'rgba(0,0,0,0.22)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center'
                                }}>
                                    <div style={{
                                        width: '46px',
                                        height: '46px',
                                        borderRadius: '50%',
                                        background: 'rgba(34,197,94,0.9)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        boxShadow: '0 4px 14px rgba(0,0,0,0.4)'
                                    }}>
                                        <Play size={20} fill="#fff" color="#fff" style={{ marginLeft: '2px' }} />
                                    </div>
                                </div>
                                <div style={{ position: 'absolute', top: '10px', right: '10px' }}>
                                    <RecordingStatusBadge status={rec.status} isPublished={rec.isPublished} />
                                </div>
                            </div>

                            {/* Metadata */}
                            <div style={{ padding: '14px 16px', flex: 1, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <h3 style={{ margin: 0, color: text, fontSize: '15px', fontWeight: '800', lineHeight: 1.35 }}>
                                    {rec.title}
                                </h3>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: textMuted }}>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                        <User size={12} /> {rec.instructor?.fullName || 'Instructor'}
                                    </span>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                        <CalendarDays size={12} /> {fmtDate(rec.recordingStartTime || rec.publishedAt || rec.createdAt)}
                                    </span>
                                    <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                        <Clock size={12} /> Duration: {fmtDur(rec.duration)}
                                    </span>
                                </div>

                                <button
                                    onClick={() => setActiveRecording(rec)}
                                    style={{
                                        marginTop: '6px',
                                        background: 'linear-gradient(135deg,#6366f1,#4f46e5)',
                                        color: '#fff',
                                        border: 'none',
                                        borderRadius: '9px',
                                        padding: '10px 14px',
                                        fontWeight: '800',
                                        fontSize: '13px',
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        gap: '6px'
                                    }}
                                >
                                    <Play size={14} fill="#fff" /> Watch Recording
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
        </section>
    );
}
