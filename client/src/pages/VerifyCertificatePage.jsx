/**
 * VerifyCertificatePage.jsx
 *
 * PUBLIC page — no login required.
 * Anyone can verify a certificate by entering or scanning the certificate ID.
 * A valid result renders the actual certificate (premium design) + details.
 *
 * Route: /verify-certificate/:certificateId?
 * This is the page the certificate QR code points to.
 */
import React, { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { certificateService } from '../services/api.jsx';
import { useTheme } from '../context/ThemeContext';

/** Extract the Certificate ID if a full verification URL was scanned or pasted. */
function extractCertificateId(raw) {
    const str = decodeURIComponent(String(raw || '')).trim();
    if (!str) return '';
    const match = str.match(/EMARE-CERT-\d{4}-[A-Z0-9]+/i);
    if (match) return match[0].toUpperCase();
    try {
        if (/^https?:\/\//i.test(str) || str.includes('/verify-certificate/')) {
            const pathPart = str.split('?')[0].split('#')[0].replace(/\/+$/, '');
            const last = pathPart.split('/').pop();
            if (last) return last.trim().toUpperCase();
        }
    } catch { /* ignore */ }
    return str.toUpperCase();
}

/** Renders the real certificate (mirrors the official PDF design). */
function CertificateDisplay({ data }) {
    const fmtDate = (dt) => dt
        ? new Date(dt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
        : '';
    const student = (data?.studentName || 'Student Name').toUpperCase();

    return (
        <div style={{ background: '#fafaf7', borderRadius: '16px', padding: '8px', boxShadow: '0 18px 40px rgba(0,0,0,0.16)' }}>
            <div style={{ border: '2px solid #c9a84c', borderRadius: '13px', padding: '3px' }}>
                <div style={{ border: '1px solid #e8c97a', borderRadius: '10px', overflow: 'hidden' }}>
                    <div style={{ background: '#0d1b4b', padding: '16px 16px', textAlign: 'center', borderBottom: '2px solid #c9a84c' }}>
                        <div style={{ color: '#e8c97a', fontSize: 11, letterSpacing: '0.28em', fontWeight: 700 }}>EMARE ICT HUB</div>
                        <div style={{ color: '#ffffff', fontSize: 'clamp(15px, 4vw, 19px)', fontWeight: 800, letterSpacing: '0.08em', marginTop: 6 }}>
                            CERTIFICATE OF COMPLETION
                        </div>
                    </div>
                    <div style={{ padding: '18px 16px', textAlign: 'center' }}>
                        <div style={{ color: '#374151', fontSize: 12 }}>This certificate is proudly presented to</div>
                        <div style={{ color: '#0d1b4b', fontSize: 'clamp(20px, 5vw, 26px)', fontWeight: 800, margin: '8px 0 2px', letterSpacing: '0.02em', lineHeight: 1.2, wordBreak: 'break-word' }}>
                            {student}
                        </div>
                        <div style={{ width: 'min(160px, 60%)', height: 2, background: '#c9a84c', margin: '0 auto 12px' }} />
                        <div style={{ color: '#374151', fontSize: 12 }}>for successfully completing</div>
                        <div style={{ color: '#0f766e', fontSize: 'clamp(15px, 4vw, 18px)', fontWeight: 700, marginTop: 6, lineHeight: 1.3 }}>{data?.course}</div>
                        <div style={{ color: '#6b7280', fontSize: 11, fontStyle: 'italic', marginTop: 8, lineHeight: 1.5 }}>
                            and has demonstrated the knowledge, skills, and dedication required to earn this credential.
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 14, marginTop: 18, paddingTop: 12, borderTop: '1px solid #d1d5db' }}>
                            <div style={{ textAlign: 'left', minWidth: 90 }}>
                                <div style={{ color: '#0d1b4b', fontSize: 11, fontWeight: 600 }}>{data?.issuer || 'Emare ICT Hub'}</div>
                                <div style={{ width: 90, height: 1, background: '#0d1b4b', margin: '5px 0 4px' }} />
                                <div style={{ color: '#6b7280', fontSize: 9 }}>Signature</div>
                            </div>
                            <div style={{ textAlign: 'center', flex: '1 1 140px' }}>
                                <div style={{ color: '#6b7280', fontSize: 8, letterSpacing: '0.1em', fontWeight: 700 }}>CERTIFICATE ID</div>
                                <div style={{ color: '#111827', fontSize: 10, fontWeight: 700, fontFamily: 'monospace', marginTop: 3, wordBreak: 'break-all' }}>{data?.certificateId}</div>
                                <div style={{ color: '#6b7280', fontSize: 8, letterSpacing: '0.1em', fontWeight: 700, marginTop: 8 }}>ISSUE DATE</div>
                                <div style={{ color: '#111827', fontSize: 10, fontWeight: 700, marginTop: 3 }}>{fmtDate(data?.issueDate)}</div>
                            </div>
                            <div style={{ textAlign: 'right', minWidth: 64 }}>
                                <div style={{ width: 46, height: 46, borderRadius: '50%', background: '#0d1b4b', color: '#e8c97a', fontSize: 8, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', marginLeft: 'auto', letterSpacing: '0.04em' }}>
                                    VERIFIED
                                    <br />✓
                                </div>
                                <div style={{ color: '#6b7280', fontSize: 8, marginTop: 6 }}>Verified Online</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

export default function VerifyCertificatePage() {
    const { certificateId: paramId } = useParams();
    const navigate = useNavigate();
    const { colors, theme } = useTheme();
    const inputRef = useRef(null);

    const [query,   setQuery]   = useState(() => extractCertificateId(paramId));
    const [loading, setLoading] = useState(false);
    const [result,  setResult]  = useState(null);   // { valid, data } | null
    const [error,   setError]   = useState('');

    // Auto-verify if ID is in URL
    useEffect(() => {
        if (paramId) {
            const clean = extractCertificateId(paramId);
            setQuery(clean);
            verify(clean);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [paramId]);

    const verify = async (id) => {
        const trimmed = extractCertificateId(id || query);
        if (!trimmed) { setError('Please enter a Certificate ID.'); return; }

        setLoading(true);
        setResult(null);
        setError('');

        try {
            const res = await certificateService.verify(trimmed);
            setResult({ valid: Boolean(res.data?.valid), data: res.data?.data || null });
        } catch (err) {
            const data = err?.response?.data;
            const isJsonNotFound = err?.response?.status === 404 && data && typeof data === 'object' && data.valid === false;
            if (isJsonNotFound) {
                setResult({ valid: false, data: null });
            } else {
                const msg = typeof data === 'object' ? data?.message : '';
                setError(msg || 'Could not reach the verification server. Please check your connection and try again.');
            }
        } finally {
            setLoading(false);
        }
    };

    const handleSubmit = (e) => {
        e.preventDefault();
        const clean = extractCertificateId(query);
        setQuery(clean);
        verify(clean);
        // Update URL for shareability
        if (clean) {
            navigate(`/verify-certificate/${encodeURIComponent(clean)}`, { replace: true });
        }
    };

    const isDark = theme === 'dark';

    const field = (label, value) => value ? (
        <div style={{ marginBottom: 14 }}>
            <div style={{ color: colors.textMuted, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                {label}
            </div>
            <div style={{ color: colors.text, fontSize: 15, fontWeight: 600 }}>{value}</div>
        </div>
    ) : null;

    return (
        <div style={{
            minHeight: '100vh',
            background: colors.bg,
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            padding: 'clamp(24px, 5vw, 60px) 16px', fontFamily: "'Outfit', sans-serif"
        }}>
            {/* Back link */}
            <div style={{ width: '100%', maxWidth: 620, marginBottom: 16 }}>
                <button onClick={() => navigate('/')} style={{
                    background: 'none', border: 'none', color: colors.textMuted,
                    cursor: 'pointer', fontSize: 14, fontWeight: 600, padding: 0,
                    display: 'flex', alignItems: 'center', gap: 6
                }}>
                    ← Back to Home
                </button>
            </div>

            {/* Card */}
            <div style={{
                width: '100%', maxWidth: 620,
                background: colors.bgCard,
                border: `1px solid ${colors.border}`,
                borderRadius: 20, padding: 'clamp(20px, 4vw, 36px) clamp(16px, 4vw, 32px)',
                boxShadow: isDark ? '0 20px 60px rgba(0,0,0,0.4)' : '0 8px 30px rgba(0,0,0,0.08)'
            }}>
                {/* Header */}
                <div style={{ textAlign: 'center', marginBottom: 32 }}>
                    <div style={{ fontSize: 48, marginBottom: 12 }}>🎓</div>
                    <h1 style={{ color: colors.text, fontSize: 24, fontWeight: 800, margin: '0 0 8px' }}>
                        Certificate Verification
                    </h1>
                    <p style={{ color: colors.textMuted, fontSize: 14, margin: 0, lineHeight: 1.6 }}>
                        Enter the Certificate ID printed on the certificate to verify its authenticity.
                    </p>
                </div>

                {/* Search form */}
                <form onSubmit={handleSubmit} style={{ marginBottom: 24 }}>
                    <label style={{
                        display: 'block', color: colors.textMuted, fontSize: 12,
                        fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 8
                    }}>
                        Certificate ID
                    </label>
                    <input
                        ref={inputRef}
                        value={query}
                        onChange={e => { setQuery(e.target.value.toUpperCase()); setResult(null); setError(''); }}
                        placeholder="e.g. EMARE-CERT-2026-000001"
                        style={{
                            width: '100%', boxSizing: 'border-box',
                            background: colors.bgInput,
                            border: `1.5px solid ${error ? '#ef4444' : colors.border}`,
                            color: colors.text,
                            padding: '13px 16px', borderRadius: 10, fontSize: 14,
                            outline: 'none', fontFamily: 'monospace', letterSpacing: '0.04em',
                            marginBottom: 14, transition: 'border-color 0.2s'
                        }}
                        autoFocus
                        spellCheck={false}
                        autoComplete="off"
                    />
                    {error && (
                        <p style={{ color: '#ef4444', fontSize: 13, fontWeight: 600, margin: '-8px 0 10px' }}>
                            ⚠ {error}
                        </p>
                    )}
                    <button
                        type="submit"
                        disabled={loading || !query.trim()}
                        style={{
                            width: '100%', padding: '13px',
                            background: loading || !query.trim()
                                ? colors.textMuted
                                : 'linear-gradient(135deg, #16a34a, #15803d)',
                            color: '#fff', border: 'none', borderRadius: 10,
                            fontSize: 15, fontWeight: 700, cursor: loading || !query.trim() ? 'not-allowed' : 'pointer',
                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                            transition: 'opacity 0.2s'
                        }}
                    >
                        {loading ? (
                            <>
                                <span style={{ display: 'inline-block', width: 16, height: 16, border: '2px solid rgba(255,255,255,0.4)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin 0.7s linear infinite' }} />
                                Verifying…
                            </>
                        ) : '🔍 Verify Certificate'}
                    </button>
                </form>

                {/* Result */}
                {result && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                        {result.valid ? (
                            <>
                                <div style={{
                                    display: 'flex', alignItems: 'center', gap: 12,
                                    borderRadius: 14, padding: '14px 18px',
                                    background: isDark ? 'rgba(16,185,129,0.1)' : '#f0fdf4',
                                    border: `1.5px solid ${isDark ? 'rgba(16,185,129,0.35)' : '#86efac'}`
                                }}>
                                    <div style={{ fontSize: 26 }}>✅</div>
                                    <div>
                                        <div style={{ color: isDark ? '#34d399' : '#065f46', fontWeight: 800, fontSize: 16 }}>
                                            Certificate is Valid
                                        </div>
                                        <div style={{ color: isDark ? '#6ee7b7' : '#047857', fontSize: 13 }}>
                                            This is an authentic certificate issued by Emare ICT Hub.
                                        </div>
                                    </div>
                                </div>

                                {/* The actual certificate */}
                                <CertificateDisplay data={result.data} />

                                {/* Details */}
                                <div style={{
                                    borderRadius: 14, padding: '18px 20px',
                                    background: isDark ? 'rgba(255,255,255,0.03)' : '#f8fafc',
                                    border: `1px solid ${colors.border}`
                                }}>
                                    {field('Certificate ID',    result.data?.certificateId)}
                                    {field('Student Name',      result.data?.studentName)}
                                    {field('Course',            result.data?.course)}
                                    {field('Issue Date',        result.data?.issueDate
                                        ? new Date(result.data.issueDate).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
                                        : null)}
                                    {field('Completion Date',   result.data?.completionDate
                                        ? new Date(result.data.completionDate).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
                                        : null)}
                                    {field('Issued by',         result.data?.issuer || 'Emare ICT Hub')}
                                    {field('Grade',             result.data?.grade)}
                                    {field('Platform',          result.data?.platform)}
                                    <div style={{ marginTop: 6 }}>
                                        <span style={{
                                            display: 'inline-flex', alignItems: 'center', gap: 5,
                                            background: isDark ? 'rgba(16,185,129,0.15)' : '#d1fae5',
                                            color: isDark ? '#34d399' : '#065f46',
                                            border: `1px solid ${isDark ? 'rgba(16,185,129,0.3)' : '#6ee7b7'}`,
                                            borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 700
                                        }}>
                                            ● Status: {result.data?.status || 'Issued'}
                                        </span>
                                    </div>
                                </div>
                            </>
                        ) : result.data ? (
                            <>
                                <div style={{
                                    display: 'flex', alignItems: 'center', gap: 12,
                                    borderRadius: 14, padding: '14px 18px',
                                    background: isDark ? 'rgba(245,158,11,0.12)' : '#fffbeb',
                                    border: `1.5px solid ${isDark ? 'rgba(245,158,11,0.4)' : '#fcd34d'}`
                                }}>
                                    <div style={{ fontSize: 26 }}>⚠️</div>
                                    <div>
                                        <div style={{ color: isDark ? '#fbbf24' : '#92400e', fontWeight: 800, fontSize: 16 }}>
                                            Certificate {result.data?.status || 'Invalid'}
                                        </div>
                                        <div style={{ color: isDark ? '#fde68a' : '#b45309', fontSize: 13 }}>
                                            This certificate was issued by Emare ICT Hub but is currently marked as {result.data?.status || 'inactive'}.
                                        </div>
                                    </div>
                                </div>

                                <div style={{
                                    borderRadius: 14, padding: '18px 20px',
                                    background: isDark ? 'rgba(255,255,255,0.03)' : '#f8fafc',
                                    border: `1px solid ${colors.border}`
                                }}>
                                    {field('Certificate ID',    result.data?.certificateId)}
                                    {field('Student Name',      result.data?.studentName)}
                                    {field('Course',            result.data?.course)}
                                    {field('Issue Date',        result.data?.issueDate
                                        ? new Date(result.data.issueDate).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
                                        : null)}
                                    {field('Issued by',         result.data?.issuer || 'Emare ICT Hub')}
                                    <div style={{ marginTop: 6 }}>
                                        <span style={{
                                            display: 'inline-flex', alignItems: 'center', gap: 5,
                                            background: isDark ? 'rgba(245,158,11,0.15)' : '#fef3c7',
                                            color: isDark ? '#fbbf24' : '#92400e',
                                            border: `1px solid ${isDark ? 'rgba(245,158,11,0.35)' : '#fcd34d'}`,
                                            borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 700
                                        }}>
                                            ● Status: {result.data?.status || 'Revoked'}
                                        </span>
                                    </div>
                                </div>
                            </>
                        ) : (
                            <div style={{
                                borderRadius: 14, padding: '20px 22px',
                                background: isDark ? 'rgba(239,68,68,0.1)' : '#fef2f2',
                                border: `1.5px solid ${isDark ? 'rgba(239,68,68,0.35)' : '#fca5a5'}`
                            }}>
                                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                                    <div style={{ fontSize: 28, flexShrink: 0 }}>❌</div>
                                    <div>
                                        <div style={{ color: isDark ? '#f87171' : '#991b1b', fontWeight: 800, fontSize: 16, marginBottom: 6 }}>
                                            Certificate Not Found
                                        </div>
                                        <div style={{ color: isDark ? '#fca5a5' : '#b91c1c', fontSize: 13, lineHeight: 1.6 }}>
                                            The ID <strong>{query}</strong> does not match any certificate issued by Emare ICT Hub.
                                            Please check the ID and try again.
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* Info footer */}
                <div style={{
                    marginTop: 24, padding: '14px 16px', borderRadius: 10,
                    background: isDark ? 'rgba(255,255,255,0.04)' : '#f8fafc',
                    border: `1px solid ${colors.border}`
                }}>
                    <p style={{ color: colors.textMuted, fontSize: 12, margin: 0, lineHeight: 1.7 }}>
                        🔒 Certificate IDs are unique and permanently stored in our database.
                        Each certificate has a different ID — even for the same course.
                        This verification is provided by <strong>Emare ICT Hub</strong>.
                    </p>
                </div>
            </div>
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </div>
    );
}
