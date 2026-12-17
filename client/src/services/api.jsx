import axios from 'axios';

// Resolve the backend API base URL in order of priority:
//   1. VITE_API_URL env var if explicitly set (e.g. http://localhost:5000/api in dev)
//   2. Relative /api — same origin. Safe in dev (Vite proxy) AND in production
//      when the Express backend serves BOTH the built SPA and the API (Render
//      combined deploys). This is required for certificate verification QR codes,
//      which load the SPA from the same origin the certificates were issued on.
//   3. Netlify only — no same-origin proxy, so fall back to the Render API host.
const API_BASE_URL = (() => {
    const fromEnv = (import.meta.env.VITE_API_URL || '').trim();
    if (fromEnv) return fromEnv;
    if (import.meta.env.DEV) return '/api';
    if (window.location.hostname.endsWith('.netlify.app') || window.location.hostname.endsWith('.vercel.app')) {
        return 'https://asamenew.onrender.com/api';
    }
    return '/api';
})();

const API = axios.create({
    baseURL: API_BASE_URL,
    withCredentials: true,
    headers: { 'Content-Type': 'application/json' }
});

const isValidStoredToken = (val) => Boolean(val && val !== 'null' && val !== 'undefined');

// The app relies on HTTP-only auth cookie for authentication.
// Keep withCredentials enabled so the backend can validate the current session.
API.interceptors.request.use(
    (config) => {
        // Also send JWT as Authorization header so it works when the HTTP-only
        // cookie isn't transmitted (e.g. phone accessing via network IP vs localhost).
        const token = localStorage.getItem('elms_token');
        if (isValidStoredToken(token)) {
            config.headers['Authorization'] = `Bearer ${token}`;
            config._sentAuthToken = token;
        } else {
            config._sentAuthToken = null;
        }
        return config;
    },
    (error) => Promise.reject(error)
);

// Handle expired session globally & seamlessly store sliding-refresh tokens
API.interceptors.response.use(
    (response) => {
        const refreshed = response?.headers?.['x-refreshed-token'];
        if (refreshed && isValidStoredToken(refreshed)) {
            localStorage.setItem('elms_token', refreshed);
        }
        return response;
    },
    (error) => {
        if (error.response?.status === 401) {
            const reqUrl = String(error.config?.url || '');
            // Auth form submissions and public routes must never trigger a session wipe / hard redirect
            const skipAuthWipe = /\/auth\/(login|register|social-login|forgot-password|reset-password|verify-email|2fa\/)/.test(reqUrl) ||
                reqUrl.startsWith('/events/');
            if (skipAuthWipe) {
                return Promise.reject(error);
            }

            // Ignore stale 401s from pre-login in-flight requests if a newer login token is already stored
            const activeToken = localStorage.getItem('elms_token');
            const sentToken = error.config?._sentAuthToken || null;
            if (isValidStoredToken(activeToken) && sentToken !== activeToken) {
                return Promise.reject(error);
            }

            localStorage.removeItem('elms_token');
            localStorage.removeItem('elms_user');
            window.dispatchEvent(new CustomEvent('emare:auth-expired'));

            const publicPaths = ['/login', '/register', '/', '/about', '/contact', '/help', '/privacy', '/terms', '/cookies', '/courses', '/search', '/categories', '/leaderboard', '/payment/callback', '/payment/success', '/payment/failed', '/events', '/verify-email', '/reset-password'];
            const currentPath = window.location.pathname;
            const isPublic = publicPaths.some(p => currentPath === p || currentPath.startsWith('/courses/') || currentPath.startsWith('/instructors/') || currentPath.startsWith('/payment/') || currentPath.startsWith('/events/') || currentPath.startsWith('/verify-certificate'));
            if (!isPublic && currentPath !== '/login' && !window.__emareRedirectingToLogin) {
                window.__emareRedirectingToLogin = true;
                // Preserve the page the user was on so they are returned here right after logging back in.
                window.location.href = `/login?redirect=${encodeURIComponent(currentPath)}`;
            }
        }
        return Promise.reject(error);
    }
);

// ── Auth API Calls ─────────────────────────────────────────
export const authService = {
    register: (data) => API.post('/auth/register', data),
    login: (data) => API.post('/auth/login', data),
    logout: () => API.post('/auth/logout'),
    getMe: () => API.get('/auth/me'),
    socialLogin: (data) => API.post('/auth/social-login', data),
    forgotPassword: (data) => API.post('/auth/forgot-password', data),
    resetPassword: (data) => API.post('/auth/reset-password', data),
    verifyEmail: (data) => API.post('/auth/verify-email', data),
    resendVerification: (data) => API.post('/auth/resend-verification', data),
    // Two-Factor Authentication
    verifyLoginTwoFactor: (data) => API.post('/auth/2fa/verify-login', data),
    resendLoginTwoFactor: (data) => API.post('/auth/2fa/resend-login-code', data),
    getTwoFactorStatus: () => API.get('/auth/2fa/status'),
    setupTwoFactor: (data) => API.post('/auth/2fa/setup', data),
    verifyTwoFactorSetup: (data) => API.post('/auth/2fa/verify-setup', data),
    sendTwoFactorManagementCode: (data) => API.post('/auth/2fa/send-management-code', data),
    disableTwoFactor: (data) => API.post('/auth/2fa/disable', data),
    testEmail: () => API.post('/auth/test-email')
};

// ── Course API Calls ───────────────────────────────────────
export const courseService = {
    getAll: () => API.get('/courses'),
    getAdminAll: () => API.get('/courses/admin/all'),
    getById: (id) => API.get(`/courses/${id}`),
    create: (data) => API.post('/courses', data),
    update: (id, data) => API.put(`/courses/${id}`, data),
    delete: (id) => API.delete(`/courses/${id}`),
    addCourseNote: (id, data) => API.post(`/courses/${id}/notes`, data),
    updateCourseNote: (id, noteId, data) => API.put(`/courses/${id}/notes/${noteId}`, data),
    deleteCourseNote: (id, noteId) => API.delete(`/courses/${id}/notes/${noteId}`),
    submitForReview: (id) => API.patch(`/courses/${id}/submit`),
    approve: (id) => API.patch(`/courses/${id}/approve`),
    publishCourse: (id) => API.patch(`/courses/${id}/publish`),
    requestRevision: (id, message) => API.patch(`/courses/${id}/request-revision`, { message }),
    reject: (id, message) => API.patch(`/courses/${id}/reject`, { message }),
    restore: (id) => API.patch(`/courses/${id}/restore`),
    feature: (id, data) => API.patch(`/courses/${id}/feature`, data),
    sendFeedback: (id, message) => API.patch(`/courses/${id}/feedback`, { message }),
    assignInstructor: (id, instructorId) => API.patch(`/courses/${id}/assign-instructor`, { instructorId }),
    removeInstructor: (id) => API.patch(`/courses/${id}/remove-instructor`),
    changeCategory: (id, technicalCategory) => API.patch(`/courses/${id}/change-category`, { technicalCategory }),
    archive: (id) => API.patch(`/courses/${id}/archive`),
    unpublish: (id) => API.patch(`/courses/${id}/unpublish`),
    duplicate: (id) => API.post(`/courses/${id}/duplicate`),
    enroll: (id, data = {}) => API.post(`/courses/${id}/enroll`, data),
    getInstructorCourses: () => API.get('/courses/instructor/mine'),
    getInstructorAnalytics: () => API.get('/courses/instructor/analytics'),
    getStudentEnrollments: () => API.get('/courses/student/enrolled'),
    toggleClearance: (enrollmentId) => API.patch(`/courses/enrollment/${enrollmentId}/clear`),
    streamVideo: (lessonId) => API.get(`/courses/lessons/${lessonId}/stream`)
};

// ── Quiz API Calls ─────────────────────────────────────────
export const quizService = {
    create: (data) => API.post('/quizzes', data),
    getByCourse: (courseId) => API.get(`/quizzes/course/${courseId}`),
    getById: (id) => API.get(`/quizzes/${id}`),
    update: (id, data) => API.put(`/quizzes/${id}`, data),
    delete: (id) => API.delete(`/quizzes/${id}`),
    getInstructorQuizzes: () => API.get('/quizzes/instructor/mine'),
    submitAttempt: (id, answers) => API.post(`/quizzes/${id}/attempt`, { answers }),
    checkQuestion: (id, questionId, selectedIndex) => API.post(`/quizzes/${id}/check`, { questionId, selectedIndex }),
    getTracking: (id) => API.get(`/quizzes/${id}/tracking`),
    getResults: (id) => API.get(`/quizzes/${id}/results`)
};

// ── User Management API Calls ──────────────────────
export const userService = {
    getAll: (params) => API.get('/users', { params }),
    getById: (id) => API.get(`/users/${id}`),
    createUser: (data) => API.post('/users', data),
    update: (id, data) => API.patch(`/users/${id}`, data),
    updateProfile: (data) => API.patch('/users/profile', data),
    getProfile: () => API.get('/auth/me'),
    resetPassword: (id, newPassword) => API.patch(`/users/${id}/reset-password`, { newPassword }),
    deactivate: (id) => API.delete(`/users/${id}`),
    updateInstructorProfile: (data) => API.put('/users/instructor/profile', data),
    getPublicStats: () => API.get('/users/stats/public')   // public — no auth needed
};

// ── Enrollment & Payment API Calls ─────────────────────────
export const enrollmentService = {
    getAll: (params) => API.get('/enrollments', { params }),
    uploadPaymentSlip: (enrollmentId, formData) => API.post(`/enrollments/${enrollmentId}/payment-slip`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
    }),
    getMyStatus: () => API.get('/enrollments/my-status'),
    approvePayment: (enrollmentId) => API.patch(`/enrollments/${enrollmentId}/approve`),
    rejectPayment: (enrollmentId) => API.patch(`/enrollments/${enrollmentId}/reject`),
    delete: (enrollmentId) => API.delete(`/enrollments/${enrollmentId}`)
};

// ── Gradebook & Submissions API Calls ──────────────────────
export const gradebookService = {
    submitAssignment: (data) => API.post('/submissions', data),
    getSubmissionsForCourse: (courseId) => API.get(`/submissions/course/${courseId}`),
    gradeSubmission: (id, data) => API.patch(`/submissions/${id}/grade`, data),
    getMyGrades: () => API.get('/grades/my-grades')
};

// ── Analytics API Calls (Admin) ────────────────────────────
export const analyticsService = {
    getOverview: () => API.get('/analytics/overview')
};

// ── Reports & Exports API Calls (Admin) ───────────────────
export const reportService = {
    export: (params) => API.get('/reports/export', { params, responseType: 'blob' })
};

// ── Admin Coupon API Calls ─────────────────────────────────
export const adminCouponService = {
    list: (params) => API.get('/admin/coupons', { params }),
    create: (data) => API.post('/admin/coupons', data),
    getById: (id) => API.get(`/admin/coupons/${id}`),
    update: (id, data) => API.put(`/admin/coupons/${id}`, data),
    delete: (id) => API.delete(`/admin/coupons/${id}`),
    setStatus: (id, active) => API.patch(`/admin/coupons/${id}/status`, { active }),
    getUsage: (id) => API.get(`/admin/coupons/${id}/usage`),
    stats: () => API.get('/admin/coupons/stats')
};

// ── Public Promotions API Calls (for all students) ────────
export const promotionService = {
    getActivePromotions: () => API.get('/coupons/active')
};

// ── Discount Subscription API Calls ───────────────────────
export const subscriptionService = {
    /**
     * GET /api/subscriptions/status
     * Primary cross-browser check. Backend is source of truth.
     * Uses the auth cookie if present (authenticated users get account-level lookup).
     * Anonymous users receive { isSubscribed: false, requiresEmail: true }.
     */
    getStatus: () => API.get('/subscriptions/status'),

    /**
     * POST /api/subscriptions/status/check-email
     * Email-based status lookup for anonymous visitors.
     * Returns { isSubscribed, status, expiresAt } — never the coupon code.
     */
    checkEmailStatus: (email) => API.post('/subscriptions/status/check-email', { email }),

    /**
     * POST /api/subscriptions/discount
     * Subscribe with email to receive a personal discount coupon.
     * Returns { success, message, expiresAt } — coupon code is NOT in response.
     */
    subscribeForDiscount: (email) => API.post('/subscriptions/discount', { email }),

    /**
     * GET /api/subscriptions/discount/check  (legacy — device fingerprint only)
     */
    checkDeviceSubscription: () => API.get('/subscriptions/discount/check')
};

// ── Category API Calls ─────────────────────────────────────
export const categoryService = {
    getAll: () => API.get('/categories'),
    create: (data) => API.post('/categories', data),
    update: (id, data) => API.put(`/categories/${id}`, data),
    delete: (id) => API.delete(`/categories/${id}`)
};

// ── Notification API Calls ─────────────────────────────────
export const notificationService = {
    getAll: () => API.get('/notifications'),
    getAdminSummary: () => API.get('/notifications/admin/summary'),
    sendAdmin: (data) => API.post('/notifications/admin/send', data),
    markAsRead: (id) => API.patch(`/notifications/${id}/read`),
    markAllAsRead: () => API.patch('/notifications/read-all'),
    delete: (id) => API.delete(`/notifications/${id}`),
    deleteAll: () => API.delete('/notifications/clear-all'),
    clearRead: () => API.delete('/notifications/clear-read')
};

// Internal and external messaging APIs (merged)
export const messageService = {
    // comm-based conversation APIs (used by the in-app chat)
    createConversation: (data) => API.post('/comm/conversations', data),
    getMyConversations: () => API.get('/comm/conversations/my'),
    sendMessage: (conversationId, data) => API.post(`/comm/conversations/${conversationId}/messages`, data),
    getMessages: (conversationId) => API.get(`/comm/conversations/${conversationId}/messages`),
    // raw messages endpoints (alternate API surface)
    getConversations: () => API.get('/messages/conversations'),
    getMessagesRaw: (conversationId) => API.get(`/messages/conversations/${conversationId}`),
    sendMessageDirect: (data) => API.post('/messages', data),
    // announcements & notifications
    getAnnouncements: () => API.get('/comm/announcements'),
    createAnnouncement: (data) => API.post('/comm/announcements', data),
    getMyNotifications: () => API.get('/comm/notifications/my'),
    markNotificationRead: (id) => API.patch(`/comm/notifications/${id}/read`)
};

// ── Review API Calls ───────────────────────────────────────
export const reviewService = {
    getCourseReviews: (courseId) => API.get(`/reviews/course/${courseId}`),
    submit: (courseId, data) => API.post(`/reviews/${courseId}`, data),
    toggleLike: (reviewId) => API.post(`/reviews/like/${reviewId}`),
    report: (reviewId, data) => API.post(`/reviews/report/${reviewId}`, data),
    moderate: (reviewId, action) => API.post(`/reviews/moderate/${reviewId}`, { action }),
    myReviews: () => API.get('/reviews/my')
};

export const feedbackService = {
    submit: (courseId, data) => API.post(`/feedback/${courseId || ''}`, data),
    myFeedback: () => API.get('/feedback/my'),
    instructorFeedback: () => API.get('/feedback/instructor'),
    respond: (feedbackId, response) => API.post(`/feedback/respond/${feedbackId}`, { response })
};

export const issueService = {
    report: (courseId, data) => API.post(`/issues/${courseId || ''}`, data),
    myIssues: () => API.get('/issues/my'),
    update: (issueId, data) => API.post(`/issues/update/${issueId}`, data)
};

// ── Certificate API Calls ──────────────────────────────────
export const certificateService = {
    // Student — issue / list
    issue:            (courseId) => API.post(`/certificates/issue/${courseId}`),
    generate:         (courseId) => API.post('/certificates/generate', { courseId }),
    getMine:          ()         => API.get('/certificates/my'),
    myCertificates:   ()         => API.get('/certificates/my'),   // alias kept for existing components
    checkEligibility: (courseId) => API.get(`/certificates/check/${courseId}`),
    // Per-enrolled-course eligibility + completion reports (single call, drives
    // the Certificates page completion tracker)
    getEligibilityOverview: ()  => API.get('/certificates/eligibility'),

    // Download — returns blob; always same certificateId on every download
    download: (id, opts = {}) => API.get(
        `/certificates/${id}/download`,
        { responseType: 'blob', ...opts }
    ),

    // Verification — PUBLIC, no auth required
    verify:       (certId) => API.get(`/certificates/verify/${certId}`),
    verifyPublic: (certId) => API.get(`/certificates/verify/${certId}`),

    // Admin
    getAllAdmin:       ()          => API.get('/certificates/admin/all'),
    generateForAdmin: (data)       => API.post('/certificates/admin/generate', data),
    reissue:          (id, data)   => API.post(`/certificates/${id}/reissue`, data),
    revoke:           (id, reason) => API.patch(`/certificates/${id}/revoke`, { reason }),
    searchAdmin:      (params)     => API.get('/certificates/admin/all', { params })
};

// ── Discussion API Calls ───────────────────────────────────
export const discussionService = {
    getByCourse: (courseId, query) => API.get(`/discussions/course/${courseId}`, { params: query }),
    create: (data) => API.post('/discussions', data),
    addReply: (id, body) => API.post(`/discussions/${id}/reply`, { body }),
    upvote: (id) => API.post(`/discussions/${id}/upvote`),
    markResolved: (id, isResolved) => API.patch(`/discussions/${id}/resolve`, { isResolved }),
    selectBestReply: (id, replyId) => API.patch(`/discussions/${id}/best-reply`, { replyId }),
    togglePin: (id) => API.patch(`/discussions/${id}/pin`),
    delete: (id) => API.delete(`/discussions/${id}`)
};

// ── Assignment API Calls ───────────────────────────────────
export const assignmentService = {
    create: (data) => API.post('/assignments', data),
    getByCourse: (courseId) => API.get(`/assignments/course/${courseId}`),
    update: (id, data) => API.put(`/assignments/${id}`, data),
    delete: (id) => API.delete(`/assignments/${id}`),
    submit: (id, data) => API.post(`/assignments/${id}/submit`, data),
    lockAiTutor: (id) => API.post(`/assignments/${id}/ai-lock`),
    getSubmissions: (id) => API.get(`/assignments/${id}/submissions`),
    gradeSubmission: (submissionId, data) => API.patch(`/assignments/submissions/${submissionId}/grade`, data),
    getMySubmissions: () => API.get('/assignments/submissions/my'),
    getMyAssignments: () => API.get('/assignments/my')
};

// ── Project API Calls ───────────────────────────────────
export const projectService = {
    create: (data) => API.post('/projects', data),
    update: (id, data) => API.put(`/projects/${id}`, data),
    getByCourse: (courseId) => API.get(`/projects/course/${courseId}`),
    getMyProjects: () => API.get('/projects/my'),
    getById: (id) => API.get(`/projects/${id}`),
    submitMultipart: (id, formData) => API.post(`/projects/${id}/submit-multipart`, formData, { headers: { 'Content-Type': 'multipart/form-data' } }),
    createTeam: (data) => API.post('/projects/teams', data),
    joinTeam: (data) => API.post('/projects/teams/join', data),
    getSubmissionsForProject: (id) => API.get(`/projects/${id}/submissions`),
    getMySubmissions: () => API.get('/projects/submissions/my'),
    gradeSubmission: (submissionId, data) => API.patch(`/projects/submissions/${submissionId}/grade`, data)
};

// ── Leaderboard API Calls (Disabled) ────────────────────────
export const leaderboardService = {
    getTop: () => Promise.resolve({ data: { success: true, data: [] } })
};

// ── Live Sessions API Calls ────────────────────────────────
export const liveSessionService = {
    getCourseSessions: (courseId) => API.get(`/live-sessions/course/${courseId}`),
    getMySessions: () => API.get('/live-sessions/me'),
    getUpcoming: () => API.get('/live-sessions/upcoming'),
    createSession: (data) => API.post('/live-sessions', data),
    markAttendance: (id) => API.put(`/live-sessions/${id}/attendance`),
    reserveSeat: (id) => API.post(`/live-sessions/${id}/reserve`),
    generateLink: (data) => API.post('/live-sessions/generate-link', data),
    getIntegrationStatus: () => API.get('/live-sessions/integrations/status'),
    saveZoomPmi: (data) => API.put('/live-sessions/integrations/zoom-pmi', data),
    deleteSession: (id) => API.delete(`/live-sessions/${id}`),
    getSession: (id) => API.get(`/live-sessions/${id}`),
    updateSession: (id, data) => API.put(`/live-sessions/${id}`, data),
    getInstructorSessions: () => API.get('/live-sessions/instructor/sessions'),
    getInstructorRecordings: () => API.get('/live-sessions/instructor/recordings'),
    getAllRecordings: (params) => API.get('/live-sessions/admin/recordings', { params }),
    getStudentUpcoming: () => API.get('/live-sessions/student/upcoming'),
    getStudentLive: () => API.get('/live-sessions/student/live'),
    startSession: (id, data) => API.post(`/live-sessions/${id}/start`, data),
    endSession: (id, data) => API.post(`/live-sessions/${id}/end`, data),
    joinSession: (id) => API.post(`/live-sessions/${id}/join`),
    startRecording: (id) => API.post(`/live-sessions/${id}/recording/start`),
    stopRecording: (id) => API.post(`/live-sessions/${id}/recording/stop`),
    uploadRecordingChunk: (id, formData) => API.post(`/live-sessions/${id}/recording/chunk`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
    }),
    uploadRecording: (id, formData) => API.post(`/live-sessions/${id}/recording/upload`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
    }),
    autoSaveRecording: (id, formData) => API.post(`/live-sessions/${id}/recording/auto-save`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
    }),
    getSessionRecording: (id) => API.get(`/live-sessions/${id}/recording`),
    getRecordingsByCourse: (courseId) => API.get(`/live-sessions/recordings/course/${courseId}`),
    getStudentRecordings: () => API.get('/live-sessions/recordings/student'),
    getRecordingById: (id) => API.get(`/live-sessions/recordings/${id}`),
    updateRecording: (id, data) => API.put(`/live-sessions/recordings/${id}`, data),
    publishRecording: (id) => API.post(`/live-sessions/recordings/${id}/publish`),
    unpublishRecording: (id) => API.post(`/live-sessions/recordings/${id}/unpublish`),
    retryRecording: (id) => API.post(`/live-sessions/recordings/${id}/retry`),
    deleteRecording: (id) => API.delete(`/live-sessions/recordings/${id}`),
    getRecordingStreamUrl: (id) => {
        const token = localStorage.getItem('elms_token');
        const base = `${API_BASE_URL}/live-sessions/recordings/${id}/stream`;
        return token ? `${base}?token=${encodeURIComponent(token)}` : base;
    },
    getBeaconStopUrl: (id) => {
        const token = localStorage.getItem('elms_token');
        const base = `${API_BASE_URL}/live-sessions/${id}/recording/beacon-stop`;
        return token ? `${base}?token=${encodeURIComponent(token)}` : base;
    }
};

// ── Learning Progress & Content Tracking API Calls ────────────────────────────
export const learningProgressService = {
    getCourseProgress: (courseId) => API.get(`/learning-progress/course/${courseId}`),
    getResumeProgress: () => API.get('/learning-progress/resume'),
    // Returns { quizRequired, quizPassed, assignmentRequired, assignmentSubmitted, canComplete }
    getLessonRequirementsStatus: (courseId, lessonId, params) => API.get(`/learning-progress/course/${courseId}/lesson/${lessonId}/requirements`, { params }),
    saveLessonProgress: (courseId, lessonId, payload) => API.post(`/learning-progress/course/${courseId}/lesson/${lessonId}/progress`, payload),
    markDocumentViewed: (courseId, lessonId) => API.post(`/learning-progress/course/${courseId}/lesson/${lessonId}/document`, {}),
    trackResourceDownload: (courseId, lessonId, payload) => API.post(`/learning-progress/course/${courseId}/lesson/${lessonId}/resource`, payload),
    // Sequential unlock state for every lesson (server computed)
    getCourseSequence: (courseId) => API.get(`/learning-progress/course/${courseId}/sequence`)
};

// ── In-Video Quiz Checkpoint API Calls ────────────────────────────────────────
export const inVideoQuizService = {
    getLessonCheckpoints: (courseId, lessonId) => API.get(`/in-video-quiz/${courseId}/${lessonId}`),
    submitCheckpointAttempt: (courseId, lessonId, payload) => API.post(`/in-video-quiz/${courseId}/${lessonId}/submit`, payload)
};

// ── AI Tutor API Calls ─────────────────────────────────────
export const aiService = {
    askQuestion: (data) => API.post('/ai/ask', data),
    getPdfContext: (pdfUrl) => API.post('/ai/pdf-context', { pdfUrl }, { timeout: 60000 }),
    getHistory: (params) => API.get('/ai/history', { params }),   // params may include { conversationId }
    clearHistory: () => API.delete('/ai/history/clear'),
    generateLearningPath: (data) => API.post('/ai/learning-path', data),
    recommendCourses: (data) => API.post('/ai/recommend-courses', data),
    generateQuiz: (data) => API.post('/ai/generate-quiz', data),
    assignmentAssistant: (data) => API.post('/ai/assignment-assistant', data),
    summarize: (data) => API.post('/ai/summarize', data),
    generateFlashcards: (data) => API.post('/ai/flashcards', data),
    generateMicroLesson: (data) => API.post('/ai/microlesson', data)
};

// ── Upload & Media API Calls (Phase 6) ─────────────────────
export const uploadService = {
    uploadFile: (formData) => API.post('/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
    })
};

/**
 * getPdfUrl
 * Resolves a PDF/file URL for display.
 *
 * Local storage URLs (/api/local-storage/files/...) are returned as-is.
 * Other URLs (Cloudinary, etc.) are returned as-is.
 */
export const getPdfUrl = (rawUrl = '') => {
    if (!rawUrl) return '';
    const trimmed = String(rawUrl).trim();

    // Already a local storage URL — pass through
    if (/\/api\/local-storage\//i.test(trimmed)) return trimmed;

    // Other URLs (Cloudinary, etc.) — return as-is
    return trimmed;
};

// ── Payment Gateway API Calls (Phase 6) ────────────────────
export const paymentService = {
    create: (data) => API.post('/payments/create', data),
    initiate: (data) => API.post('/payments/initiate', data),
    verify: (txRef) => API.get(`/payments/verify/${txRef}`),
    verifyChapa: (txRef) => API.get(`/payments/chapa/verify/${txRef}`),
    history: () => API.get('/payments/history'),
    invoice: (id) => API.get(`/payments/invoice/${id}`),
    applyCoupon: (data) => API.post('/payments/coupon', data)
};

// ── Audit Logs API Calls (Admin) ──────────────────────────
export const auditService = {
    getLogs: (params) => API.get('/audit-logs', { params }),
    getStats: () => API.get('/audit-logs/stats')
};

// ── System API Calls (Admin) ─────────────────────────────────
export const systemService = {
    getSettings: () => API.get('/system/settings'),
    getPublicStatus: () => API.get('/system/public-status'),
    updateSettings: (data) => API.put('/system/settings', data),
    resetToDefaults: () => API.post('/system/settings/reset-defaults'),
    createBackup: () => API.post('/system/backup'),
    restoreDatabase: (data) => API.post('/system/database/restore', data),
    optimizeDatabase: () => API.post('/system/database/optimize'),
    getDatabaseCollections: () => API.get('/system/database/collections'),
    getDatabaseStorage: () => API.get('/system/database/storage'),
    clearCache: () => API.post('/system/cache/clear')
};

// ── Content Management API Calls (Admin) ──────────────────
export const contentService = {
    getPage: (page) => API.get(`/content/${page}`),
    savePage: (page, data) => API.put(`/content/${page}`, data),
    getAll: () => API.get('/content'),
    addItem: (page, item) => API.post(`/content/${page}/items`, item),
    updateItem: (page, itemId, item) => API.put(`/content/${page}/items/${itemId}`, item),
    deleteItem: (page, itemId) => API.delete(`/content/${page}/items/${itemId}`),
    togglePublishItem: (page, itemId) => API.patch(`/content/${page}/items/${itemId}/toggle-publish`)
};

// ── Calendar API Calls (Admin) ────────────────────────────
export const calendarService = {
    getEvents: (params) => API.get('/calendar', { params }),
    createEvent: (data) => API.post('/calendar', data),
    updateEvent: (id, data) => API.put(`/calendar/${id}`, data),
    deleteEvent: (id) => API.delete(`/calendar/${id}`)
};

// ── Event Management API Calls (Admin) ─────────────────────
export const eventService = {
    getPublished: () => API.get('/events/published'),
    getAll: (params) => API.get('/events/admin/all', { params }),
    getStats: () => API.get('/admin/events/stats'),
    getById: (id) => API.get(`/admin/events/${id}`),
    create: (data) => API.post('/admin/events', data),
    update: (id, data) => API.put(`/admin/events/${id}`, data),
    remove: (id) => API.delete(`/admin/events/${id}`),
    validate: (id) => API.post(`/admin/events/${id}/validate`),
    approve: (id) => API.post(`/admin/events/${id}/approve`),
    reject: (id, data) => API.post(`/admin/events/${id}/reject`, data),
    cancel: (id, data) => API.post(`/admin/events/${id}/cancel`, data),
    regenerateMeeting: (id, data) => API.post(`/admin/events/${id}/regenerate-meeting`, data),
    generateMeetingLink: (data) => API.post('/admin/events/meetings/generate', data),
    getCategories: () => API.get('/events/admin/categories'),
    // PUT /api/events/admin/validate/:id — unified { status, rejectionReason }
    setStatus: (id, data) => API.put(`/events/admin/validate/${id}`, data),
    getAttendees: (id) => API.get(`/admin/events/${id}/attendees`),
    updateAttendance: (id, regId, data) => API.put(`/admin/events/${id}/attendees/${regId}/attendance`, data)
};

// ── Public Events API (Visitor) ────────────────────────────
export const publicEventService = {
    getAll: () => API.get('/events/published'),
    getBySlug: (slug, params = {}) => API.get(`/events/${slug}`, { params }),
    register: (slug, data) => API.post(`/events/register/${slug}`, data),
    verifyPayment: (txRef) => API.get(`/events/verify-payment/${txRef}`),
    recordAttendance: (slug) => API.post(`/events/${slug}/attendance`),
    submitFeedback: (slug, data) => API.post(`/events/${slug}/feedback`, data)
};

// ── Newsletter API (Visitor) ────────────────────────────────
export const newsletterService = {
    // Stored locally as no backend endpoint exists yet
    subscribe: (email) => {
        const subscribers = JSON.parse(localStorage.getItem('newsletter_subscribers') || '[]');
        if (!subscribers.includes(email)) subscribers.push(email);
        localStorage.setItem('newsletter_subscribers', JSON.stringify(subscribers));
        return Promise.resolve({ success: true, email });
    }
};

// ── Public Instructor API (Visitor) ────────────────────────
export const publicInstructorService = {
    getAll: () => API.get('/users?role=Instructor').catch(() => ({ data: { data: [] } })),
    getById: (id) => API.get(`/users/${id}`)
};

export default API;
