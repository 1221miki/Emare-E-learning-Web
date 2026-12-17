const jwt = require('jsonwebtoken');
const User = require('../models/User');

const extractBearer = (req) => {
    const authHeader = req.headers && req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const raw = authHeader.slice(7).trim();
    if (!raw || raw === 'null' || raw === 'undefined') return null;
    return raw;
};

const extractCookie = (req) => {
    const raw = req.cookies && req.cookies.token;
    if (!raw || raw === 'expired' || raw === 'null' || raw === 'undefined') return null;
    return raw;
};

const verifyTokenToUser = async (token) => {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('-securedPassword');
    if (!user) return { error: { status: 401, message: 'User no longer exists.' } };
    if (!user.isActive) return { error: { status: 401, message: 'Your account has been deactivated. Contact admin.' } };

    if (user.isSuspended) {
        user.suspendedStatus = {
            isSuspended: true,
            reason: user.suspensionReason,
            suspensionDate: user.suspensionDate,
            suspensionEndDate: user.suspensionEndDate
        };
    }

    return { user, decoded };
};

const maybeRefreshSlidingToken = (user, decoded, res) => {
    try {
        if (!decoded?.exp || !res?.setHeader) return;
        const msRemaining = decoded.exp * 1000 - Date.now();
        // Refresh silently when less than 3 days remain on the JWT
        if (msRemaining > 0 && msRemaining < 3 * 24 * 60 * 60 * 1000) {
            const freshToken = jwt.sign(
                { id: user._id, lastLogin: user.lastLoginTimestamp ? user.lastLoginTimestamp.getTime() : Date.now() },
                process.env.JWT_SECRET,
                { expiresIn: process.env.JWT_EXPIRE || '7d' }
            );
            res.setHeader('X-Refreshed-Token', freshToken);
            const isProd = process.env.NODE_ENV === 'production';
            res.cookie('token', freshToken, {
                httpOnly: true,
                path: '/',
                secure: isProd,
                sameSite: isProd ? 'None' : 'lax',
                maxAge: 7 * 24 * 60 * 60 * 1000
            });
        }
    } catch {
        // Non-fatal
    }
};

/**
 * protect - Verifies JWT from Authorization Bearer header or HTTP-Only cookie and hydrates req.user.
 * Checks Bearer header first so a fresh login token is never shadowed by a stale/expired cookie.
 */
const protect = async (req, res, next) => {
    const bearerToken = extractBearer(req);
    const cookieToken = extractCookie(req);
    const candidates = [bearerToken, cookieToken].filter((t, i, arr) => t && arr.indexOf(t) === i);

    if (candidates.length === 0) {
        return res.status(401).json({
            success: false,
            message: 'Not authorized to access this resource. Please log in.'
        });
    }

    let lastError = { status: 401, message: 'Session expired or token invalid. Please log in again.' };

    for (const token of candidates) {
        try {
            const result = await verifyTokenToUser(token);
            if (result.user) {
                req.user = result.user;
                maybeRefreshSlidingToken(result.user, result.decoded, res);
                return next();
            }
            if (result.error) {
                lastError = result.error;
            }
        } catch {
            // Try next candidate token if another source (e.g. cookie vs Bearer) exists
        }
    }

    return res.status(lastError.status || 401).json({
        success: false,
        message: lastError.message || 'Session expired or token invalid. Please log in again.'
    });
};

/**
 * authorizeRoles - Restricts route access to specific user roles
 * Usage: authorizeRoles('Admin', 'Instructor')
 */
const authorizeRoles = (...allowedRoles) => {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.assignedRole)) {
            return res.status(403).json({
                success: false,
                message: `Access denied. Role '${req.user ? req.user.assignedRole : 'Guest'}' is not authorized for this action.`
            });
        }
        next();
    };
};

const denySuspendedActions = (req, res, next) => {
    if (req.user?.isSuspended) {
        return res.status(403).json({
            success: false,
            message: 'Your account is suspended. You can browse the site, but cannot perform this action.'
        });
    }
    next();
};

/**
 * optionalProtect - Optionally verifies JWT and hydrates req.user if token is present
 */
const optionalProtect = async (req, res, next) => {
    const bearerToken = extractBearer(req);
    const cookieToken = extractCookie(req);
    const candidates = [bearerToken, cookieToken].filter((t, i, arr) => t && arr.indexOf(t) === i);

    for (const token of candidates) {
        try {
            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            const user = await User.findById(decoded.id).select('-securedPassword');
            if (user && user.isActive) {
                req.user = user;
                break;
            }
        } catch {
            // Try next candidate or continue as guest
        }
    }
    next();
};

module.exports = { protect, authorizeRoles, denySuspendedActions, optionalProtect };
