import React, { createContext, useState, useContext, useEffect, useCallback } from 'react';
import { authService } from '../services/api';

const AuthContext = createContext(null);

export const useAuth = () => useContext(AuthContext);

const hasValidToken = () => {
    const t = localStorage.getItem('elms_token');
    return Boolean(t && t !== 'null' && t !== 'undefined');
};

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(() => {
        // Only hydrate cached user if a valid token actually exists alongside it
        if (!hasValidToken()) {
            localStorage.removeItem('elms_token');
            localStorage.removeItem('elms_user');
            return null;
        }
        try {
            const saved = localStorage.getItem('elms_user');
            return saved ? JSON.parse(saved) : null;
        } catch {
            return null;
        }
    });
    const [loading] = useState(false);

    // Keep React auth state synced when API interceptor invalidates an expired session
    useEffect(() => {
        const handleExpired = () => setUser(null);
        window.addEventListener('emare:auth-expired', handleExpired);
        return () => window.removeEventListener('emare:auth-expired', handleExpired);
    }, []);

    // On first mount, silently verify token with the server.
    // Guard against races where the user logs in while the initial getMe() is still in flight.
    useEffect(() => {
        const verifySession = async () => {
            if (!hasValidToken()) return;
            const startedToken = localStorage.getItem('elms_token');
            try {
                const { data } = await authService.getMe();
                if (localStorage.getItem('elms_token') === startedToken && data?.data) {
                    localStorage.setItem('elms_user', JSON.stringify(data.data));
                    setUser(data.data);
                }
            } catch (err) {
                const status = err?.response?.status;
                if (status === 401 && localStorage.getItem('elms_token') === startedToken) {
                    localStorage.removeItem('elms_token');
                    localStorage.removeItem('elms_user');
                    setUser(null);
                }
            }
        };
        verifySession();
    }, []);

    const persistSession = (token, userData) => {
        window.__emareRedirectingToLogin = false;
        if (token) localStorage.setItem('elms_token', token);
        if (userData) localStorage.setItem('elms_user', JSON.stringify(userData));
        setUser(userData || null);
    };

    const login = useCallback(async (accountEmail, securedPassword) => {
        const normalizedEmail = accountEmail?.trim().toLowerCase();
        const { data } = await authService.login({ accountEmail: normalizedEmail, securedPassword });
        if (data?.twoFactorRequired) {
            return data;
        }
        persistSession(data.token, data.data);
        return data;
    }, []);

    const verifyTwoFactorLogin = useCallback(async (pendingToken, code) => {
        const { data } = await authService.verifyLoginTwoFactor({ pendingToken, code });
        persistSession(data.token, data.data);
        return data.data;
    }, []);

    const resendTwoFactorLoginCode = useCallback(async (pendingToken) => {
        const { data } = await authService.resendLoginTwoFactor({ pendingToken });
        return data;
    }, []);

    const register = useCallback(async (formData) => {
        const { data } = await authService.register(formData);
        return data;
    }, []);

    const verifyEmail = useCallback(async (payload) => {
        const { data } = await authService.verifyEmail(payload);
        return data;
    }, []);

    const resendVerification = useCallback(async (payload) => {
        const { data } = await authService.resendVerification(payload);
        return data;
    }, []);

    const socialAuth = useCallback(async (providerData) => {
        const { data } = await authService.socialLogin(providerData);
        persistSession(data.token, data.data);
        return data.data;
    }, []);

    const requestPasswordReset = useCallback(async (accountEmail) => {
        const { data } = await authService.forgotPassword({ accountEmail });
        return data;
    }, []);

    const resetPassword = useCallback(async (resetToken, newPassword) => {
        const { data } = await authService.resetPassword({ resetToken, newPassword });
        persistSession(data.token, data.data);
        return data.data;
    }, []);

    const logout = useCallback(async () => {
        try { await authService.logout(); } catch { /* ignore network errors on logout */ }
        localStorage.removeItem('elms_token');
        localStorage.removeItem('elms_user');
        setUser(null);
    }, []);

    const updateUser = useCallback((updates) => {
        setUser((prevUser) => {
            const updatedUser = { ...prevUser, ...updates };
            localStorage.setItem('elms_user', JSON.stringify(updatedUser));
            return updatedUser;
        });
    }, []);

    const value = {
        user,
        loading,
        login,
        verifyTwoFactorLogin,
        resendTwoFactorLoginCode,
        register,
        verifyEmail,
        resendVerification,
        socialAuth,
        requestPasswordReset,
        resetPassword,
        logout,
        updateUser,
        isAuthenticated: !!user,
        isAdmin: user?.assignedRole === 'Admin',
        isInstructor: user?.assignedRole === 'Instructor',
        isStudent: user?.assignedRole === 'Student',
        isSuspended: user?.isSuspended || false,
        suspensionReason: user?.suspensionReason || '',
        suspensionEndDate: user?.suspensionEndDate || null,
    };

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
};
