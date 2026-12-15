import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { aiService, uploadService } from '../services/api';
import axios from 'axios';
import { getAiTutorBlocked, subscribeAiTutorBlocked, AI_TUTOR_BLOCKED_MESSAGE } from '../utils/aiTutorBlock';
import MarkdownRenderer from './MarkdownRenderer';

export default function AiAssistant({ context = {}, initialPrompt = { prompt: '', id: null } }) {
    const { colors } = useTheme();
    const [isOpen, setIsOpen] = useState(false);
    const [isMinimized, setIsMinimized] = useState(false);
    const [messages, setMessages] = useState([
        {
            sender: 'ai',
            text: `Hello! I am your Emare AI Learning Assistant. ${context.courseName ? `Let's review ${context.courseName} together.` : 'How can I help you with your studies today?'}`,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }
    ]);
    const [input, setInput] = useState('');
    const [isTyping, setIsTyping] = useState(false);
    const [lastResponse, setLastResponse] = useState('');
    const [error, setError] = useState('');
    const [history, setHistory] = useState([]);
    const [serverHistory, setServerHistory] = useState([]);
    const [showQuickPrompts, setShowQuickPrompts] = useState(true);
    const [attachedFile, setAttachedFile] = useState(null);
    const [pdfText, setPdfText] = useState('');
    const [pdfUrl, setPdfUrl] = useState('');
    const [uploadingFile, setUploadingFile] = useState(false);
    const [voiceListening, setVoiceListening] = useState(false);
    const [editingMessageIndex, setEditingMessageIndex] = useState(null);
    // Assessment restriction: when an AI-Tutor-disabled quiz/assignment is
    // open, the tutor is completely hidden and every entry point is blocked.
    const [blockedReason, setBlockedReasonState] = useState(getAiTutorBlocked());
    const blockedRef = useRef(getAiTutorBlocked());
    useEffect(() => subscribeAiTutorBlocked((reason) => {
        blockedRef.current = reason;
        setBlockedReasonState(reason);
        if (reason) setIsOpen(false);
    }), []);
    const messagesEndRef = useRef(null);
    const fileInputRef = useRef(null);
    const recognitionRef = useRef(null);
    const voiceActiveRef = useRef(false);
    const autoPdfLoadedRef = useRef('');

    // ── Auto-load the current lesson's PDF ────────────────────────────────
    // When mounted inside a lesson workspace that has notes (context.lessonPdfUrl),
    // extract its text once so every question is answered from the actual
    // course material — same quality as asking the AI Tutor with the PDF attached.
    useEffect(() => {
        const pdfUrl = context?.lessonPdfUrl;
        if (!pdfUrl || autoPdfLoadedRef.current === pdfUrl) return;
        autoPdfLoadedRef.current = pdfUrl;
        let cancelled = false;
        (async () => {
            try {
                setUploadingFile(true);
                const res = await aiService.getPdfContext(pdfUrl);
                if (cancelled) return;
                const text = res.data?.data?.pdfText || '';
                if (text) {
                    setPdfText(text);
                    setPdfUrl(pdfUrl);
                    const name = res.data?.data?.fileName || 'lesson-notes.pdf';
                    // Show it as the attached document (without a real File object)
                    setAttachedFile(prev => prev || {
                        name,
                        autoLoaded: true,
                        type: 'application/pdf',
                        size: text.length || 0
                    });
                }
            } catch (err) {
                console.warn('[AiAssistant] Could not auto-load lesson PDF:', err?.response?.data?.message || err.message);
            } finally {
                if (!cancelled) setUploadingFile(false);
            }
        })();
        return () => { cancelled = true; };
    }, [context?.lessonPdfUrl]);

    const assistantCourseLabel = context.courseName || 'General Study';
    const storageKey = useMemo(() => `emare-ai-${assistantCourseLabel.replace(/\s+/g, '-').toLowerCase()}`, [assistantCourseLabel]);
    const storageMessageKey = `${storageKey}-messages`;
    const storageHistoryKey = `${storageKey}-history`;

    useEffect(() => {
        scrollToBottom();
    }, [messages, isTyping]);

    useEffect(() => {
        const savedMessages = window.localStorage.getItem(storageMessageKey);
        const savedHistory = window.localStorage.getItem(storageHistoryKey);

        if (savedMessages) {
            try {
                const parsed = JSON.parse(savedMessages);
                if (Array.isArray(parsed) && parsed.length) {
                    setMessages(parsed);
                }
            } catch (err) {
                console.warn('Failed to parse saved AI messages', err);
            }
        }

        if (savedHistory) {
            try {
                const parsed = JSON.parse(savedHistory);
                if (Array.isArray(parsed)) {
                    setHistory(parsed);
                }
            } catch (err) {
                console.warn('Failed to parse saved AI history', err);
            }
        }

        const loadServerHistory = async () => {
            try {
                const response = await aiService.getHistory();
                if (response.data?.success) {
                    setServerHistory(response.data.data);
                }
            } catch (err) {
                console.warn('Failed to load server AI history', err);
            }
        };

        loadServerHistory();
    }, [storageMessageKey, storageHistoryKey]);

    useEffect(() => {
        if (context.courseName && messages.length === 1 && messages[0].sender === 'ai') {
            setMessages([
                {
                    sender: 'ai',
                    text: `Hello! I am your Emare AI Learning Assistant. Let's review ${context.courseName} together.`,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                }
            ]);
        }
    }, [context.courseName]);

    const scrollToBottom = () => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    };

    const quickPrompts = useMemo(
        () => [
            {
                label: 'Summarize my latest lesson', tag: 'Summary',
                prompt: 'Summarize my latest lesson using ONLY the attached lesson document. Cover: the main topic, key concepts, tools/tech stack mentioned, the workflow or steps described, and why it matters. Group the summary under clear headings with short bullet points.'
            },
            {
                label: 'Explain this topic in simple terms', tag: 'Explain',
                prompt: 'Explain this lesson topic in simple terms using ONLY the attached lesson document. Start with a beginner-friendly analogy, then explain step by step how it works, then list the key terms from the document with one-line definitions.'
            },
            {
                label: 'Generate a short quiz for me', tag: 'Practice',
                prompt: 'Generate a practice quiz STRICTLY from the attached lesson document: 5 questions mixing multiple-choice (A-D), true/false, and fill-in-the-blank, ordered easy to hard. After the questions, give an answer key with a one-line explanation per answer.'
            },
            {
                label: 'Help me debug this code', tag: 'Code',
                prompt: 'From the attached lesson document, extract every code snippet, configuration file, command, or repository/folder structure it mentions. Present each as a properly formatted code block with a short explanation of what it does and common mistakes students make with it.'
            },
            {
                label: 'Review my assignment instructions', tag: 'Review',
                prompt: 'Review the attached lesson document as if it were my assignment brief. Extract: the objective, the tasks/requirements, key deliverables, prerequisites, evaluation criteria if present, and pitfalls to avoid. Present everything as an actionable checklist.'
            },
            {
                label: 'Create flashcards for this lesson', tag: 'Study',
                prompt: 'Create flashcards from the attached lesson document: at least 8 question-and-answer pairs covering the most testable facts, definitions, commands and concepts. Format each card exactly as **Q:** question on one line and *A:* answer on the next.'
            },
            { label: 'Translate notes to Amharic', tag: 'Translate' },
            { label: 'Build a 3-day study plan', tag: 'Plan' }
        ],
        []
    );

    const addMessage = (msg) => setMessages((prev) => [...prev, msg]);

    const saveHistoryItem = (query) => {
        setHistory((prev) => {
            const updated = [query, ...prev.filter((item) => item !== query)].slice(0, 8);
            window.localStorage.setItem(storageHistoryKey, JSON.stringify(updated));
            return updated;
        });
    };

    const reloadServerHistory = async () => {
        try {
            const response = await aiService.getHistory();
            if (response.data?.success) {
                setServerHistory(response.data.data);
            }
        } catch (err) {
            console.warn('Failed to reload server AI history', err);
        }
    };

    const handleSend = async (e, questionOverride, userMessage) => {
        if (e) e.preventDefault?.();
        // Hard stop — tutor is disabled for the current restricted assessment
        if (blockedRef.current) {
            setError(blockedRef.current);
            return;
        }
        const query = (questionOverride || input).trim();
        if (!query) return;
        setError('');

        const messageText = (userMessage || query).trim();
        if (editingMessageIndex !== null && questionOverride == null) {
            setMessages((prev) => prev.map((msg, idx) => idx === editingMessageIndex ? {
                ...msg,
                text: messageText,
                timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            } : msg));
            setEditingMessageIndex(null);
        } else {
            addMessage({
                sender: 'user',
                text: messageText,
                timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            });
        }

        if (!questionOverride) setInput('');
        setIsTyping(true);

        try {
            const payloadContext = {
                ...context,
                pdfText: pdfText || undefined,
                pdfUrl: pdfUrl || undefined,
                attachedPdfName: attachedFile?.name || undefined
            };

            const response = await aiService.askQuestion({ question: query, courseContext: payloadContext });
            const answer = response.data?.data?.answer || 'Sorry, I could not generate a response. Please try again.';
            addMessage({
                sender: 'ai',
                text: answer,
                timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            });
            setLastResponse(answer);
            saveHistoryItem(query);
            reloadServerHistory();
        } catch (err) {
            const fallback = "I couldn't connect to the AI service right now. Please try again or check your network.";
            addMessage({
                sender: 'ai',
                text: fallback,
                timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            });
            setError(err?.response?.data?.message || fallback);
        } finally {
            setIsTyping(false);
        }
    };

    useEffect(() => {
        if (initialPrompt?.prompt && !blockedRef.current) {
            setIsOpen(true);
            setIsMinimized(false);
            setTimeout(() => {
                handleSend(null, initialPrompt.prompt);
            }, 200);
        }
    }, [initialPrompt?.id]);

    useEffect(() => {
        window.localStorage.setItem(storageMessageKey, JSON.stringify(messages));
    }, [messages, storageMessageKey]);

    const handleQuickPrompt = (prompt) => {
        if (blockedRef.current) { setError(blockedRef.current); return; }
        if (!isOpen) setIsOpen(true);
        if (isMinimized) setIsMinimized(false);
        const entry = quickPrompts.find(q => q.label === prompt);
        const richPrompt = entry?.prompt || prompt;
        setInput(prompt);
        // Send the rich instruction to the AI, but show the friendly label
        handleSend(null, richPrompt, prompt);
    };

    // Paste guard — while restricted, pasted exam/assignment content never
    // enters the tutor input, so it can't be forwarded to the AI.
    const handlePasteGuard = (e) => {
        if (!blockedRef.current) return;
        e.preventDefault();
        setError(blockedRef.current);
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSend(null);
        }
    };

    const handleCopyResponse = async () => {
        if (!lastResponse) return;
        try {
            await navigator.clipboard.writeText(lastResponse);
            setError('Response copied to clipboard!');
            setTimeout(() => setError(''), 2200);
        } catch (err) {
            console.warn('Copy failed', err);
            setError('Unable to copy response.');
            setTimeout(() => setError(''), 2200);
        }
    };

    const handleAttachClick = () => {
        fileInputRef.current?.click();
    };

    const handleFileChange = async (event) => {
        const file = event.target.files?.[0];
        if (!file) return;

        if (file.type !== 'application/pdf') {
            setError('Only PDF files are supported for AI attachments.');
            setTimeout(() => setError(''), 3000);
            return;
        }

        setAttachedFile(file);
        setUploadingFile(true);
        setError('Uploading PDF...');

        try {
            const formData = new FormData();
            formData.append('file', file);
            const response = await uploadService.uploadFile(formData);
            const uploadData = response.data?.data || {};

            setPdfText(uploadData.pdfText || '');
            setPdfUrl(uploadData.url || '');
            setError(`PDF attached: ${file.name}`);
        } catch (err) {
            console.warn('PDF upload failed', err);
            setAttachedFile(null);
            setPdfText('');
            setPdfUrl('');
            setError('PDF upload failed. Please try again.');
        } finally {
            setUploadingFile(false);
            setTimeout(() => setError(''), 3000);
        }
    };

    const handleClearAttachment = () => {
        setAttachedFile(null);
        setPdfText('');
        setPdfUrl('');
        setError('PDF attachment removed.');
        setTimeout(() => setError(''), 2400);
    };

    const handleEditMessage = (index) => {
        const message = messages[index];
        if (!message || message.sender !== 'user') return;
        setInput(message.text);
        setEditingMessageIndex(index);
        setError('Editing previous query. Make your changes and press Update.');
        setTimeout(() => setError(''), 3000);
    };

    const handleAskPdfQuestion = () => {
        if (!attachedFile && !pdfText) {
            setError('Attach a PDF first.');
            setTimeout(() => setError(''), 2400);
            return;
        }
        const question = input.trim();
        if (!question) {
            setError('Type your question about the attached PDF first.');
            setTimeout(() => setError(''), 2400);
            return;
        }

        const prompt = `Please answer the following question using only the attached PDF document titled "${attachedFile?.name || 'uploaded document'}". Do not use external knowledge unless the answer is directly present in the PDF. Question: ${question}`;
        setInput('');
        handleSend(null, prompt, question);
    };

    const stopVoiceRecognition = () => {
        voiceActiveRef.current = false;
        setVoiceListening(false);
        if (recognitionRef.current) {
            try {
                recognitionRef.current.onend = null;
                recognitionRef.current.stop();
            } catch (err) {
                console.warn('Voice recognition stop failed:', err);
            }
        }
    };

    const handleVoiceToggle = () => {
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

        if (!SpeechRecognition) {
            setError('Voice input is not supported in this browser. Please use Chrome, Edge, or another browser with Web Speech support.');
            setTimeout(() => setError(''), 4200);
            return;
        }

        if (voiceListening) {
            stopVoiceRecognition();
            setError('Voice input stopped.');
            setTimeout(() => setError(''), 1800);
            return;
        }

        try {
            const recognition = new SpeechRecognition();
            recognition.lang = 'en-US';
            recognition.continuous = false;
            recognition.interimResults = true;
            recognition.maxAlternatives = 1;

            recognition.onstart = () => {
                voiceActiveRef.current = true;
                setVoiceListening(true);
                setError('Microphone on. Listening for your voice...');
            };

            recognition.onresult = (event) => {
                let transcript = '';
                for (let i = 0; i < event.results.length; i += 1) {
                    transcript += event.results[i][0]?.transcript || '';
                }

                const cleaned = transcript.trim();
                if (cleaned) {
                    setInput((prev) => {
                        const next = prev ? `${prev} ${cleaned}` : cleaned;
                        return next;
                    });
                    setError('Voice captured. Review and send when ready.');
                }
            };

            recognition.onerror = (event) => {
                console.warn('Speech recognition error:', event.error, event.message);
                const fallbackMessage = event.error === 'not-allowed'
                    ? 'Microphone access was denied. Please allow microphone permission and try again.'
                    : event.error === 'no-speech'
                        ? 'No speech was detected. Please try again.'
                        : `Voice input error: ${event.error}.`;
                setError(fallbackMessage);
                stopVoiceRecognition();
            };

            recognition.onend = () => {
                if (!voiceActiveRef.current) {
                    setVoiceListening(false);
                    return;
                }
                setVoiceListening(false);
                voiceActiveRef.current = false;
            };

            recognitionRef.current = recognition;
            recognition.start();
        } catch (err) {
            console.warn('Could not start speech recognition:', err);
            setError('Could not access the microphone. Please check browser permissions and try again.');
            setTimeout(() => setError(''), 4000);
        }
    };

    useEffect(() => {
        return () => {
            stopVoiceRecognition();
        };
    }, []);

    const handleRegenerate = () => {
        const lastQuestion = [...messages].reverse().find((m) => m.sender === 'user');
        if (lastQuestion) {
            handleSend(null, lastQuestion.text);
        }
    };

    const s = {
        container: {
            position: 'fixed',
            bottom: '16px',
            right: '16px',
            zIndex: 9999,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            maxWidth: 'calc(100vw - 32px)'
        },
        toggleBtn: {
            width: '58px',
            height: '58px',
            borderRadius: '50%',
            background: `linear-gradient(135deg, ${colors.primary}, ${colors.accent})`,
            color: '#fff',
            border: 'none',
            boxShadow: '0 18px 40px rgba(0,0,0,0.22)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '28px',
            transition: 'transform 0.2s',
            zIndex: 10
        },
        chatBox: {
            width: isMinimized ? 'min(360px, calc(100vw - 32px))' : 'clamp(310px, 30vw, 430px)',
            maxWidth: 'calc(100vw - 32px)',
            height: isMinimized ? 'auto' : 'min(calc(100dvh - 32px), 780px)',
            maxHeight: 'calc(100dvh - 32px)',
            background: colors.bgCard,
            border: `1px solid ${colors.border}`,
            borderRadius: '20px',
            boxShadow: '0 22px 55px rgba(0,0,0,0.22)',
            display: isOpen ? 'flex' : 'none',
            flexDirection: 'column',
            overflow: 'hidden',
            transformOrigin: 'bottom right',
            animation: 'scaleIn 0.2s ease',
            fontFamily: "'Inter', sans-serif",
            boxSizing: 'border-box'
        },
        header: {
            background: `linear-gradient(135deg, ${colors.primary}, ${colors.accent})`,
            color: '#fff',
            padding: isMinimized ? '12px 16px' : '14px 16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '10px',
            flexShrink: 0
        },
        headerActions: {
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            flexShrink: 0
        },
        title: {
            margin: 0,
            fontSize: '15px',
            fontWeight: 800,
            display: 'flex',
            alignItems: 'center',
            gap: '10px'
        },
        subtitle: {
            fontSize: '12px',
            color: 'rgba(255,255,255,0.92)',
            marginTop: '6px',
            lineHeight: 1.4
        },
        headerMeta: {
            fontSize: '11px',
            color: 'rgba(255,255,255,0.82)',
            marginTop: '8px'
        },
        closeBtn: {
            background: 'rgba(255,255,255,0.16)',
            border: 'none',
            color: '#fff',
            cursor: 'pointer',
            fontSize: '18px',
            borderRadius: '12px',
            width: '32px',
            height: '32px',
            lineHeight: '1',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
        },
        scrollBody: {
            flex: '1 1 auto',
            minHeight: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            WebkitOverflowScrolling: 'touch',
            overscrollBehavior: 'contain'
        },
        promptCollapsible: {
            display: 'flex',
            gap: '10px',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px 8px',
            borderBottom: `1px solid ${colors.border}`,
            flexShrink: 0
        },
        promptToggle: {
            border: 'none',
            background: 'transparent',
            color: colors.text,
            cursor: 'pointer',
            fontSize: '12px',
            flexShrink: 0
        },
        promptBar: {
            display: 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            gap: '8px',
            padding: '10px 16px 14px',
            background: colors.bgCard,
            flexShrink: 0
        },
        promptChip: {
            background: colors.bgInput,
            border: `1px solid ${colors.border}`,
            borderRadius: '14px',
            padding: '9px 12px',
            color: colors.text,
            fontSize: '12px',
            fontWeight: 700,
            cursor: 'pointer',
            transition: 'transform 0.2s, background 0.2s',
            textAlign: 'left',
            wordBreak: 'break-word'
        },
        actionBar: {
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))',
            gap: '8px',
            padding: '10px 16px',
            background: colors.bgCard,
            borderBottom: `1px solid ${colors.border}`,
            flexShrink: 0
        },
        actionButton: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            padding: '9px 10px',
            borderRadius: '14px',
            border: `1px solid ${colors.border}`,
            background: colors.bgInput,
            color: colors.text,
            fontSize: '12px',
            cursor: 'pointer'
        },
        msgArea: {
            flex: '1 0 auto',
            padding: '14px 16px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            background: colors.bg,
            minHeight: '160px'
        },
        editBtn: {
            marginTop: '6px',
            padding: '6px 10px',
            borderRadius: '12px',
            border: '1px solid rgba(0,0,0,0.12)',
            background: colors.bgInput,
            color: colors.text,
            fontSize: '11px',
            cursor: 'pointer'
        },
        msgRow: (isUser) => ({
            display: 'flex',
            gap: '12px',
            alignItems: 'flex-end',
            justifyContent: isUser ? 'flex-end' : 'flex-start'
        }),
        avatar: (isUser) => ({
            width: '34px',
            height: '34px',
            borderRadius: '50%',
            display: 'grid',
            placeItems: 'center',
            fontSize: '16px',
            background: isUser ? colors.primary : colors.accent,
            color: '#fff',
            flexShrink: 0
        }),
        msgBubble: (isUser) => ({
            maxWidth: '100%',
            padding: '12px 15px',
            borderRadius: isUser ? '18px 18px 4px 18px' : '18px 18px 18px 4px',
            background: isUser ? colors.primary : colors.bgInput,
            color: isUser ? '#fff' : colors.text,
            border: isUser ? 'none' : `1px solid ${colors.border}`,
            whiteSpace: isUser ? 'pre-wrap' : 'normal',
            wordBreak: 'break-word',
            fontSize: '14px',
            lineHeight: 1.6,
            position: 'relative'
        }),
        msgMeta: {
            marginTop: '6px',
            fontSize: '11px',
            color: colors.textMuted,
            display: 'flex',
            justifyContent: 'space-between',
            gap: '12px'
        },
        pdfBadge: {
            marginTop: '8px',
            alignSelf: 'flex-start',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '6px 10px',
            borderRadius: '14px',
            background: colors.primary,
            color: '#fff',
            fontSize: '11px',
            fontWeight: 700
        },
        helperBar: {
            padding: '12px 16px',
            borderTop: `1px solid ${colors.border}`,
            background: colors.bgCard,
            flexShrink: 0
        },
        helperText: {
            fontSize: '12px',
            color: colors.textMuted,
            lineHeight: 1.5
        },
        pdfPreviewCard: {
            marginTop: '12px',
            padding: '14px',
            borderRadius: '16px',
            background: colors.bgInput,
            border: `1px solid ${colors.border}`
        },
        pdfPreviewHeader: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            marginBottom: '10px'
        },
        pdfPreviewBody: {
            display: 'grid',
            gap: '8px'
        },
        pdfPreviewMeta: {
            fontSize: '11px',
            color: colors.textMuted
        },
        pdfPreviewActions: {
            display: 'flex',
            gap: '10px',
            flexWrap: 'wrap'
        },
        pdfActionBtn: {
            background: colors.primary,
            border: 'none',
            color: '#fff',
            borderRadius: '14px',
            padding: '8px 12px',
            cursor: 'pointer',
            fontSize: '12px'
        },
        pdfActionLink: {
            color: colors.primary,
            fontSize: '12px',
            fontWeight: '700',
            textDecoration: 'none',
            display: 'inline-flex',
            alignItems: 'center'
        },
        clearAttachmentBtn: {
            background: 'transparent',
            border: '1px solid rgba(255,255,255,0.4)',
            color: '#fff',
            borderRadius: '14px',
            padding: '6px 12px',
            cursor: 'pointer',
            fontSize: '12px'
        },
        subActions: {
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap'
        },
        badge: {
            padding: '6px 10px',
            borderRadius: '12px',
            background: colors.bgInput,
            color: colors.text,
            fontSize: '11px'
        },
        ratingRow: {
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
        },
        ratingStar: (active) => ({
            cursor: 'pointer',
            color: active ? colors.primary : colors.textMuted,
            fontSize: '16px'
        }),
        inputForm: {
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            padding: '12px 14px 14px',
            background: colors.bgCard,
            borderTop: `1px solid ${colors.border}`,
            flexShrink: 0
        },
        textarea: {
            width: '100%',
            minHeight: '56px',
            maxHeight: '140px',
            resize: 'vertical',
            overflowY: 'auto',
            borderRadius: '14px',
            border: `1px solid ${colors.border}`,
            background: colors.bgInput,
            color: colors.text,
            padding: '10px 12px',
            fontSize: '14px',
            outline: 'none',
            lineHeight: 1.5,
            boxSizing: 'border-box'
        },
        inputHint: {
            fontSize: '11px',
            color: colors.textMuted,
            padding: '0 2px',
            lineHeight: 1.35
        },
        inputRow: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: '10px'
        },
        sendBtn: {
            background: colors.primary,
            border: 'none',
            color: '#fff',
            borderRadius: '14px',
            padding: '0 18px',
            cursor: 'pointer',
            fontSize: '14px',
            minHeight: '40px',
            fontWeight: 700
        },
        typingIndicator: {
            fontSize: '12px',
            color: colors.textMuted,
            padding: '8px 12px',
            borderRadius: '16px',
            background: colors.bgInput,
            alignSelf: 'center',
            maxWidth: 'fit-content'
        },
        attachmentLabel: {
            marginTop: '6px',
            fontSize: '12px',
            color: colors.textMuted
        }
    };

    // ── Restricted mode: the tutor is not rendered at all — no floating
    // button, no panel, no shortcuts. Only a clear notice is displayed.
    if (blockedReason) {
        return (
            <div style={{ position: 'fixed', bottom: '20px', right: '20px', zIndex: 9998, maxWidth: 'min(320px, calc(100vw - 40px))' }}>
                <div role="alert" aria-live="polite" style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    background: '#fef2f2',
                    color: '#991b1b',
                    border: '1px solid #fecaca',
                    borderRadius: '12px',
                    padding: '12px 16px',
                    fontSize: '13px',
                    fontWeight: '700',
                    boxShadow: '0 8px 24px rgba(239,68,68,0.25)'
                }}>
                    <span aria-hidden="true" style={{ fontSize: '18px' }}>🔒</span>
                    <span>{blockedReason}</span>
                </div>
            </div>
        );
    }

    return (
        <div className="emare-ai-container" style={s.container}>
            <style>
                {`
                @keyframes scaleIn {
                    from { opacity: 0; transform: scale(0.94); }
                    to { opacity: 1; transform: scale(1); }
                }
                .emare-ai-container button:hover { transform: scale(1.02); }
                @media (max-width: 1199px) {
                    .emare-ai-chatbox:not(.is-minimized) {
                        width: clamp(300px, 44vw, 420px) !important;
                    }
                }
                @media (max-width: 900px) {
                    .emare-ai-chatbox:not(.is-minimized) {
                        width: min(400px, calc(100vw - 24px)) !important;
                    }
                }
                @media (max-width: 640px) {
                    .emare-ai-container {
                        left: 8px !important;
                        right: 8px !important;
                        bottom: 8px !important;
                        align-items: flex-end !important;
                        max-width: calc(100vw - 16px) !important;
                    }
                    .emare-ai-chatbox:not(.is-minimized) {
                        width: calc(100vw - 16px) !important;
                        max-width: none !important;
                        height: calc(100dvh - 16px) !important;
                        max-height: calc(100dvh - 16px) !important;
                        border-radius: 16px !important;
                    }
                    .emare-ai-chatbox.is-minimized {
                        width: min(320px, calc(100vw - 16px)) !important;
                        max-width: calc(100vw - 16px) !important;
                    }
                    .emare-ai-prompt-bar {
                        grid-template-columns: 1fr !important;
                    }
                }
                @media (max-height: 520px) {
                    .emare-ai-chatbox:not(.is-minimized) {
                        height: calc(100dvh - 16px) !important;
                        max-height: calc(100dvh - 16px) !important;
                    }
                    .emare-ai-header {
                        padding: 10px 14px !important;
                    }
                    .emare-ai-input-form {
                        padding: 8px 12px 10px !important;
                        gap: 6px !important;
                    }
                    .emare-ai-textarea {
                        min-height: 44px !important;
                        max-height: 88px !important;
                        padding: 8px 10px !important;
                    }
                }
                `}
            </style>

            <div id="ai-assistant-root" className={`emare-ai-chatbox${isMinimized ? ' is-minimized' : ''}`} style={s.chatBox}>
                <div className="emare-ai-header" style={s.header}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <h3 style={s.title}><span>⊡</span> Emare AI Tutor</h3>
                    </div>
                    <div style={s.headerActions}>
                        <button
                            type="button"
                            onClick={() => setIsMinimized((prev) => !prev)}
                            style={s.closeBtn}
                            aria-label={isMinimized ? 'Restore AI assistant' : 'Minimize AI assistant'}
                            title={isMinimized ? 'Restore' : 'Minimize'}
                        >
                            {isMinimized ? '□' : '−'}
                        </button>
                        <button
                            type="button"
                            onClick={() => { setIsOpen(false); setIsMinimized(false); }}
                            style={s.closeBtn}
                            aria-label="Close AI assistant"
                            title="Close"
                        >
                            ×
                        </button>
                    </div>
                </div>

                {!isMinimized && (
                    <>
                        <div className="emare-ai-scroll-body" style={s.scrollBody}>
                            <div style={s.promptCollapsible}>
                                <span style={{ fontSize: '12px', fontWeight: 600, color: colors.textMuted }}>Quick prompts</span>
                                <button type="button" style={s.promptToggle} onClick={() => setShowQuickPrompts((prev) => !prev)}>
                                    {showQuickPrompts ? 'Hide' : 'Show'} prompts
                                </button>
                            </div>

                            {showQuickPrompts && (
                                <div className="emare-ai-prompt-bar" style={s.promptBar}>
                                    {quickPrompts.slice(0, 6).map((prompt) => (
                                        <button key={prompt.label} type="button" style={s.promptChip} onClick={() => handleQuickPrompt(prompt.label)}>
                                            <strong>{prompt.tag}</strong> · {prompt.label}
                                        </button>
                                    ))}
                                </div>
                            )}

                            <div className="emare-ai-action-bar" style={s.actionBar}>
                                <button type="button" style={s.actionButton} onClick={handleAttachClick} disabled={uploadingFile}>
                                    {uploadingFile ? 'Uploading PDF...' : '◈ Attach PDF'}
                                </button>
                                <button type="button" style={s.actionButton} onClick={handleVoiceToggle}>{voiceListening ? '◈ Stop' : '◈ Voice input'}</button>
                                <button type="button" style={s.actionButton} onClick={handleCopyResponse}>▤ Copy response</button>
                            </div>

                            <div style={s.msgArea}>
                                {messages.map((m, i) => {
                                    const isUser = m.sender === 'user';
                                    return (
                                        <div key={i} style={s.msgRow(isUser)}>
                                            {!isUser && <div style={s.avatar(false)}>AI</div>}
                                            <div style={{ minWidth: 0, maxWidth: isUser ? '82%' : '88%' }}>
                                                <div style={s.msgBubble(isUser)}>
                                                    {isUser ? m.text : <MarkdownRenderer content={m.text} isDark={colors.isDark} />}
                                                </div>
                                                {!isUser && (attachedFile || pdfText) && (
                                                    <div style={s.pdfBadge}>PDF Verified</div>
                                                )}
                                                {isUser && (
                                                    <button type="button" style={s.editBtn} onClick={() => handleEditMessage(i)}>Edit</button>
                                                )}
                                                <div style={s.msgMeta}>
                                                    <span>{isUser ? 'You' : 'Emare AI'}</span>
                                                    <span>{m.timestamp || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                                </div>
                                            </div>
                                            {isUser && <div style={s.avatar(true)}>◉</div>}
                                        </div>
                                    );
                                })}
                                {isTyping && <div style={s.typingIndicator}>AI is typing...</div>}
                                <div ref={messagesEndRef} />
                            </div>

                            {(error || attachedFile) && (
                                <div style={s.helperBar}>
                                    {error && (
                                        <div style={s.helperText}>{error}</div>
                                    )}
                                    {attachedFile && (
                                        <div style={{ ...s.pdfPreviewCard, marginTop: error ? '10px' : 0 }}>
                                            <div style={s.pdfPreviewHeader}>
                                                <strong>Attached PDF:</strong>
                                                <button type="button" style={s.clearAttachmentBtn} onClick={handleClearAttachment}>Remove</button>
                                            </div>
                                            <div style={s.pdfPreviewBody}>
                                                <div><strong>{attachedFile.name}</strong></div>
                                                <div style={s.pdfPreviewMeta}>{attachedFile.type} • {(attachedFile.size / 1024).toFixed(1)} KB</div>
                                                <div style={s.pdfPreviewActions}>
                                                    <button type="button" style={s.pdfActionBtn} onClick={handleAskPdfQuestion}>Ask PDF question</button>
                                                    <button type="button" style={s.pdfActionBtn} onClick={async () => {
                                                        if (!attachedFile && !pdfText) return setError('Attach a PDF first.');
                                                        setIsTyping(true);
                                                        try {
                                                            const content = pdfText || '';
                                                            const res = await aiService.summarize({ text: content, courseContext: context });
                                                            const summary = res.data?.data?.answer || res.data?.data || res.data?.answer || res.data;
                                                            addMessage({ sender: 'ai', text: `Summary:\n\n${summary}`, timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
                                                            setLastResponse(summary);
                                                        } catch (err) {
                                                            console.warn('Summarize failed', err);
                                                            setError('Failed to summarize PDF.');
                                                        } finally { setIsTyping(false); }
                                                    }}>Generate Summary</button>
                                                    <button type="button" style={s.pdfActionBtn} onClick={async () => {
                                                        if (!attachedFile && !pdfText) return setError('Attach a PDF first.');
                                                        setIsTyping(true);
                                                        try {
                                                            const content = pdfText || '';
                                                            const res = await aiService.generateFlashcards({ content });
                                                            const cards = res.data?.data?.cards || res.data?.data?.cards || res.data?.data || res.data?.cards || res.data;
                                                            const text = Array.isArray(cards) ? cards.map((c, i) => `${i+1}. Q: ${c.q}\nA: ${c.a}`).join('\n\n') : JSON.stringify(cards, null, 2);
                                                            addMessage({ sender: 'ai', text: `Flashcards generated:\n\n${text}`, timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
                                                            setLastResponse(text);
                                                        } catch (err) {
                                                            console.warn('Flashcards failed', err);
                                                            setError('Failed to generate flashcards.');
                                                        } finally { setIsTyping(false); }
                                                    }}>Generate Flashcards</button>
                                                    <button type="button" style={s.pdfActionBtn} onClick={async () => {
                                                        if (!attachedFile && !pdfText) return setError('Attach a PDF first.');
                                                        setIsTyping(true);
                                                        try {
                                                            const topicContext = { topic: attachedFile?.name || context.courseName || 'Uploaded content' };
                                                            const res = await aiService.generateMicroLesson(topicContext);
                                                            const lesson = res.data?.data?.answer || res.data?.data || res.data?.answer || res.data;
                                                            addMessage({ sender: 'ai', text: `Microlesson:\n\n${lesson}`, timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
                                                            setLastResponse(lesson);
                                                        } catch (err) {
                                                            console.warn('Microlesson failed', err);
                                                            setError('Failed to generate microlesson.');
                                                        } finally { setIsTyping(false); }
                                                    }}>Generate Microlesson</button>
                                                    {pdfUrl && (
                                                        <a href={pdfUrl} target="_blank" rel="noreferrer" style={s.pdfActionLink}>Open PDF</a>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>

                        <form onSubmit={handleSend} className="emare-ai-input-form" style={s.inputForm}>
                            <textarea
                                rows={2}
                                placeholder="Ask anything..."
                                value={input}
                                onChange={(e) => setInput(e.target.value)}
                                onKeyDown={handleKeyDown}
                                onPaste={handlePasteGuard}
                                className="emare-ai-textarea"
                                style={s.textarea}
                            />
                            <div style={s.inputRow}>
                                <button type="submit" style={s.sendBtn}>{isTyping ? 'Sending...' : editingMessageIndex !== null ? 'Update' : 'Send'}</button>
                            </div>
                        </form>
                    </>
                )}
            </div>

            {!isOpen && (
                <button
                    onClick={() => { setIsOpen(true); setIsMinimized(false); }}
                    style={s.toggleBtn}
                    onMouseOver={(e) => (e.currentTarget.style.transform = 'scale(1.08)')}
                    onMouseOut={(e) => (e.currentTarget.style.transform = 'scale(1)')}
                    aria-label="Open AI assistant"
                >
                    ⊡
                </button>
            )}

            <input ref={fileInputRef} type="file" accept="application/pdf" style={{ display: 'none' }} onChange={handleFileChange} />
        </div>
    );
}
