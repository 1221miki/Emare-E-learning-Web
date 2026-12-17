import React from 'react';
import { Loader, CheckCircle, AlertCircle, UploadCloud, EyeOff } from 'lucide-react';

/**
 * RecordingStatusBadge
 * Displays the official recording lifecycle statuses:
 * - Recording (REC)
 * - Processing
 * - Uploading (with optional progress %)
 * - Published (or Unpublished when isPublished === false)
 * - Failed
 */
export default function RecordingStatusBadge({ status, progress = null, isPublished = null, style = {} }) {
    const raw = String(status || '').toLowerCase().trim();

    let config = {
        label: 'Published',
        bg: 'rgba(34,197,94,0.15)',
        color: '#4ade80',
        border: '1px solid rgba(34,197,94,0.3)',
        icon: <CheckCircle size={12} />
    };

    if (raw === 'recording') {
        config = {
            label: 'REC',
            bg: 'rgba(239,68,68,0.18)',
            color: '#f87171',
            border: '1px solid rgba(239,68,68,0.45)',
            icon: <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: '#ef4444', display: 'inline-block', animation: 'recPulse 1s infinite' }} />
        };
    } else if (raw === 'processing') {
        config = {
            label: 'Processing',
            bg: 'rgba(234,179,8,0.15)',
            color: '#facc15',
            border: '1px solid rgba(234,179,8,0.35)',
            icon: <Loader size={12} style={{ animation: 'recSpin 1s linear infinite' }} />
        };
    } else if (raw === 'uploading') {
        const pct = typeof progress === 'number' && progress > 0 && progress < 100 ? ` ${Math.round(progress)}%` : '';
        config = {
            label: `Uploading${pct}`,
            bg: 'rgba(59,130,246,0.16)',
            color: '#60a5fa',
            border: '1px solid rgba(59,130,246,0.38)',
            icon: <UploadCloud size={12} />
        };
    } else if (raw === 'failed') {
        config = {
            label: 'Failed',
            bg: 'rgba(239,68,68,0.15)',
            color: '#f87171',
            border: '1px solid rgba(239,68,68,0.35)',
            icon: <AlertCircle size={12} />
        };
    } else if (isPublished === false || raw === 'draft') {
        config = {
            label: 'Unpublished',
            bg: 'rgba(148,163,184,0.15)',
            color: '#cbd5e1',
            border: '1px solid rgba(148,163,184,0.3)',
            icon: <EyeOff size={12} />
        };
    } else if (raw === 'published' || raw === 'ready' || raw === 'available') {
        config = {
            label: 'Published',
            bg: 'rgba(34,197,94,0.15)',
            color: '#4ade80',
            border: '1px solid rgba(34,197,94,0.3)',
            icon: <CheckCircle size={12} />
        };
    }

    return (
        <span
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '3px 9px',
                borderRadius: '20px',
                fontSize: '11px',
                fontWeight: '800',
                letterSpacing: raw === 'recording' ? '0.6px' : '0',
                background: config.bg,
                color: config.color,
                border: config.border,
                ...style
            }}
        >
            {config.icon}
            {config.label}
            <style>{`
                @keyframes recPulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.3; transform: scale(0.85); } }
                @keyframes recSpin { to { transform: rotate(360deg); } }
            `}</style>
        </span>
    );
}
