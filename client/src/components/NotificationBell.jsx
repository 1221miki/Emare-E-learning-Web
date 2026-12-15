import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Bell, Trash2, CheckCircle2, CheckCheck } from 'lucide-react';
import { notificationService } from '../services/api';
import { useTheme } from '../context/ThemeContext';

export default function NotificationBell() {
    const { colors } = useTheme();
    const [notifications, setNotifications] = useState([]);
    const [unreadCount, setUnreadCount] = useState(0);
    const [isOpen, setIsOpen] = useState(false);
    const [filter, setFilter] = useState('all'); // 'all' | 'unread'
    const [panelStyle, setPanelStyle] = useState({
        width: 'min(380px, calc(100vw - 24px))',
        maxHeight: 'min(500px, calc(100vh - 32px))',
        top: '100%',
        left: 0
    });
    const dropdownRef = useRef(null);
    const buttonRef = useRef(null);

    const updatePanelPosition = useCallback(() => {
        const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
        const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
        const margin = 12;
        const panelWidth = Math.min(380, Math.max(260, vw - margin * 2));
        const rect = buttonRef.current?.getBoundingClientRect();

        if (!rect || (rect.width === 0 && rect.height === 0 && rect.left === 0 && rect.top === 0)) {
            setPanelStyle({
                width: `${panelWidth}px`,
                maxWidth: `calc(100vw - ${margin * 2}px)`,
                maxHeight: `${Math.min(500, vh - margin * 2)}px`,
                top: margin,
                left: margin
            });
            return;
        }

        const isLeftHalf = rect.left + rect.width / 2 < vw / 2;
        const rawLeft = isLeftHalf ? rect.left : rect.right - panelWidth;
        const clampedLeft = Math.max(margin, Math.min(rawLeft, vw - panelWidth - margin));

        const spaceBelow = vh - rect.bottom - margin - 8;
        const spaceAbove = rect.top - margin - 8;
        const openBelow = spaceBelow >= 280 || spaceBelow >= spaceAbove;

        if (openBelow) {
            setPanelStyle({
                width: `${panelWidth}px`,
                maxWidth: `calc(100vw - ${margin * 2}px)`,
                maxHeight: `${Math.max(200, Math.min(500, spaceBelow))}px`,
                top: Math.max(margin, rect.bottom + 8),
                left: clampedLeft
            });
        } else {
            setPanelStyle({
                width: `${panelWidth}px`,
                maxWidth: `calc(100vw - ${margin * 2}px)`,
                maxHeight: `${Math.max(200, Math.min(500, spaceAbove))}px`,
                bottom: Math.max(margin, vh - rect.top + 8),
                left: clampedLeft
            });
        }
    }, []);

    useEffect(() => {
        if (!isOpen) return undefined;
        updatePanelPosition();
        window.addEventListener('resize', updatePanelPosition);
        window.addEventListener('scroll', updatePanelPosition, true);
        return () => {
            window.removeEventListener('resize', updatePanelPosition);
            window.removeEventListener('scroll', updatePanelPosition, true);
        };
    }, [isOpen, updatePanelPosition]);

    useEffect(() => {
        fetchNotifications();
        const interval = setInterval(fetchNotifications, 30000); // Poll every 30s
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) setIsOpen(false);
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const fetchNotifications = async () => {
        try {
            const res = await notificationService.getAll();
            const list = res.data.data || [];
            setNotifications(list);
            setUnreadCount(res.data.unreadCount ?? list.filter(n => n.isRead === false || n.read === false).length);
        } catch { /* silent */ }
    };

    const handleMarkAllRead = async () => {
        setUnreadCount(0);
        setNotifications(prev => prev.map(n => ({ ...n, isRead: true, read: true })));
        try {
            await notificationService.markAllAsRead();
        } catch (err) {
            console.error('Failed to mark all as read:', err);
        }
    };

    const handleMarkRead = async (id) => {
        const target = notifications.find(n => n._id === id);
        const wasUnread = target && (target.isRead === false || target.read === false);
        if (wasUnread) {
            setUnreadCount(prev => Math.max(0, prev - 1));
        }
        setNotifications(prev => prev.map(n => n._id === id ? { ...n, isRead: true, read: true } : n));
        try {
            await notificationService.markAsRead(id);
        } catch (err) {
            console.error('Failed to mark as read:', err);
        }
    };

    const handleDeleteSingle = async (e, id) => {
        e.stopPropagation();
        const target = notifications.find(n => n._id === id);
        const wasUnread = target && (target.isRead === false || target.read === false);
        setNotifications(prev => prev.filter(n => n._id !== id));
        if (wasUnread) {
            setUnreadCount(prev => Math.max(0, prev - 1));
        }
        try {
            await notificationService.delete(id);
        } catch (err) {
            console.error('Failed to delete notification:', err);
        }
    };

    const handleClearRead = async () => {
        setNotifications(prev => prev.filter(n => n.isRead === false && n.read === false));
        try {
            await notificationService.clearRead();
        } catch (err) {
            console.error('Failed to clear read notifications:', err);
        }
    };

    const handleDeleteAll = async () => {
        const confirmed = window.confirm('Are you sure you want to delete all notifications? This action cannot be undone.');
        if (!confirmed) return;
        setNotifications([]);
        setUnreadCount(0);
        try {
            await notificationService.deleteAll();
        } catch (err) {
            console.error('Failed to delete all notifications:', err);
        }
    };

    const typeIcons = {
        enrollment: '▧', payment: '◈', grade: '▤', quiz: '?',
        announcement: '◈', certificate: '', badge: '️',
        review: '', assignment: '▤', system: '◈️'
    };

    const unreadList = notifications.filter(n => n.isRead === false || n.read === false);
    const readCount = notifications.length - unreadList.length;
    const displayedNotifications = filter === 'unread' ? unreadList : notifications;

    return (
        <div ref={dropdownRef} style={{ position: 'relative' }}>
            <button
                ref={buttonRef}
                onClick={() => setIsOpen(!isOpen)} 
                style={{
                    background: 'transparent', 
                    border: 'none', 
                    cursor: 'pointer',
                    position: 'relative', 
                    padding: '6px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: '8px',
                    color: colors.text
                }}
                title="Notifications"
                aria-label="Notifications"
            >
                <Bell size={20} strokeWidth={2} />
                {unreadCount > 0 && (
                    <span style={{
                        position: 'absolute', 
                        top: '0px', 
                        right: '0px',
                        background: '#ef4444', 
                        color: '#fff', 
                        borderRadius: '999px',
                        minWidth: '16px', 
                        height: '16px', 
                        fontSize: '10px',
                        fontWeight: '800', 
                        display: 'flex', 
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '0 3px',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.2)'
                    }}>{unreadCount > 9 ? '9+' : unreadCount}</span>
                )}
            </button>

            {isOpen && (
                <div style={{
                    position: 'fixed',
                    ...panelStyle,
                    display: 'flex',
                    flexDirection: 'column',
                    background: colors.bgCard,
                    border: `1px solid ${colors.border}`,
                    borderRadius: '12px',
                    boxShadow: '0 12px 32px rgba(0,0,0,0.3)',
                    zIndex: 1200,
                    overflow: 'hidden',
                    boxSizing: 'border-box',
                    direction: 'ltr',
                    textAlign: 'left'
                }}>
                    {/* Header Top: Title & Bulk Actions */}
                    <div style={{
                        padding: '12px 14px',
                        borderBottom: `1px solid ${colors.border}`,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '8px',
                        background: colors.bg,
                        flexShrink: 0
                    }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <span style={{ fontWeight: '800', fontSize: '14px', color: colors.text }}>Notifications</span>
                            {unreadCount > 0 && (
                                <span style={{ background: '#ef4444', color: '#fff', fontSize: '10px', fontWeight: 800, borderRadius: 99, padding: '1px 6px', flexShrink: 0 }}>
                                    {unreadCount}
                                </span>
                            )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
                            {unreadCount > 0 && (
                                <button
                                    onClick={handleMarkAllRead}
                                    title="Mark all as read"
                                    style={{
                                        background: 'transparent', border: 'none', color: colors.primary,
                                        fontSize: '11px', fontWeight: '700', cursor: 'pointer',
                                        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 4px',
                                        whiteSpace: 'nowrap'
                                    }}
                                >
                                    <CheckCircle2 size={12} /> Read all
                                </button>
                            )}
                            {notifications.length > 0 && (
                                <button
                                    onClick={handleDeleteAll}
                                    title="Delete all notifications"
                                    style={{
                                        background: 'transparent', border: 'none', color: '#ef4444',
                                        fontSize: '11px', fontWeight: '700', cursor: 'pointer',
                                        display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 4px',
                                        whiteSpace: 'nowrap'
                                    }}
                                >
                                    <Trash2 size={12} /> Delete all
                                </button>
                            )}
                        </div>
                    </div>

                    {/* Filter and Clear Read Bar */}
                    <div style={{
                        padding: '8px 14px',
                        borderBottom: `1px solid ${colors.border}`,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '8px',
                        background: colors.bgInput || colors.bgCard,
                        fontSize: '11px',
                        flexShrink: 0
                    }}>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            <button
                                onClick={() => setFilter('all')}
                                style={{
                                    background: filter === 'all' ? colors.primary : 'transparent',
                                    color: filter === 'all' ? '#fff' : colors.textMuted,
                                    border: 'none',
                                    borderRadius: '6px',
                                    padding: '4px 8px',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                    whiteSpace: 'nowrap'
                                }}
                            >
                                All ({notifications.length})
                            </button>
                            <button
                                onClick={() => setFilter('unread')}
                                style={{
                                    background: filter === 'unread' ? colors.primary : 'transparent',
                                    color: filter === 'unread' ? '#fff' : colors.textMuted,
                                    border: 'none',
                                    borderRadius: '6px',
                                    padding: '4px 8px',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                    whiteSpace: 'nowrap'
                                }}
                            >
                                Unread ({unreadList.length})
                            </button>
                        </div>

                        {readCount > 0 && (
                            <button
                                onClick={handleClearRead}
                                title="Remove read notifications"
                                style={{
                                    background: 'transparent', border: 'none', color: colors.textMuted,
                                    fontSize: '11px', fontWeight: 600, cursor: 'pointer',
                                    display: 'inline-flex', alignItems: 'center', gap: 4,
                                    whiteSpace: 'nowrap'
                                }}
                            >
                                <CheckCheck size={12} /> Clear read
                            </button>
                        )}
                    </div>

                    {/* Scrollable Notifications List */}
                    <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', WebkitOverflowScrolling: 'touch' }}>
                        {displayedNotifications.length === 0 ? (
                            <div style={{ padding: '36px 16px', textAlign: 'center', color: colors.textMuted, fontSize: '13px' }}>
                                {filter === 'unread' ? 'No unread notifications' : 'No notifications yet'}
                            </div>
                        ) : (
                            displayedNotifications.map(n => {
                                const isUnread = n.isRead === false || n.read === false;
                                return (
                                    <div
                                        key={n._id}
                                        onClick={() => handleMarkRead(n._id)}
                                        style={{
                                            padding: '12px 14px',
                                            cursor: 'pointer',
                                            borderBottom: `1px solid ${colors.border}`,
                                            background: isUnread ? 'rgba(34,197,94,0.08)' : 'transparent',
                                            transition: 'background 0.15s',
                                            display: 'flex',
                                            gap: '10px',
                                            alignItems: 'flex-start',
                                            width: '100%',
                                            boxSizing: 'border-box'
                                        }}
                                    >
                                        <span style={{ fontSize: '18px', flexShrink: 0, marginTop: 1 }}>{typeIcons[n.type] || '◈'}</span>
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '4px 8px' }}>
                                                <div style={{
                                                    fontWeight: isUnread ? '800' : '600',
                                                    fontSize: '13px',
                                                    color: colors.text,
                                                    lineHeight: 1.35,
                                                    flex: '1 1 160px',
                                                    minWidth: 0,
                                                    whiteSpace: 'normal',
                                                    wordBreak: 'break-word',
                                                    overflowWrap: 'anywhere'
                                                }}>
                                                    {n.title}
                                                </div>
                                                <div style={{ fontSize: '11px', color: colors.textMuted, flexShrink: 0, whiteSpace: 'nowrap', lineHeight: 1.35 }}>
                                                    {n.createdAt ? new Date(n.createdAt).toLocaleDateString() : ''}
                                                </div>
                                            </div>
                                            <div style={{
                                                fontSize: '12px',
                                                color: colors.textMuted,
                                                lineHeight: 1.45,
                                                marginTop: '4px',
                                                whiteSpace: 'normal',
                                                wordBreak: 'break-word',
                                                overflowWrap: 'anywhere'
                                            }}>
                                                {n.message || n.body}
                                            </div>
                                        </div>

                                        {/* Single item delete trash icon */}
                                        <button
                                            type="button"
                                            onClick={(e) => handleDeleteSingle(e, n._id)}
                                            title="Delete notification"
                                            aria-label="Delete notification"
                                            style={{
                                                background: 'transparent',
                                                border: 'none',
                                                color: colors.textMuted,
                                                cursor: 'pointer',
                                                padding: '4px',
                                                borderRadius: '4px',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                flexShrink: 0,
                                                marginTop: 1,
                                                transition: 'color 0.15s, background 0.15s'
                                            }}
                                            onMouseEnter={(e) => {
                                                e.currentTarget.style.color = '#ef4444';
                                                e.currentTarget.style.background = 'rgba(239, 68, 68, 0.12)';
                                            }}
                                            onMouseLeave={(e) => {
                                                e.currentTarget.style.color = colors.textMuted;
                                                e.currentTarget.style.background = 'transparent';
                                            }}
                                        >
                                            <Trash2 size={14} aria-hidden="true" />
                                        </button>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
