'use strict';

const crypto = require('crypto');

const SESSION_COOKIE = 'aroz_session';
const CSRF_COOKIE = 'aroz_csrf';
const FLASH_COOKIE = 'aroz_flash';
const SESSION_SECONDS = 7 * 24 * 60 * 60;

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch (_) {
      /* ignore malformed cookie */
    }
  }
  return out;
}

function b64url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function sign(value, secret) {
  return b64url(crypto.createHmac('sha256', secret).update(value).digest());
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function createToken(user, secret) {
  const payload = b64url(JSON.stringify({ uid: user.id, role: user.role, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS }));
  return `${payload}.${sign(payload, secret)}`;
}

function verifyToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!safeEqual(signature, sign(payload, secret))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (!data || !Number.isInteger(data.uid) || typeof data.role !== 'string') return null;
    if (!Number.isInteger(data.exp) || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function dashboardFor(role) {
  if (role === 'admin') return '/admin';
  if (role === 'company') return '/company';
  return '/seeker';
}

function createAuth({ store, secret }) {
  function getCookies(req) {
    if (!req._arozCookies) req._arozCookies = parseCookies(req.headers.cookie);
    return req._arozCookies;
  }

  function clearSession(req, res) {
    res.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: req.secure });
  }

  function setSession(req, res, user) {
    res.cookie(SESSION_COOKIE, createToken(user, secret), {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      maxAge: SESSION_SECONDS * 1000,
    });
  }

  function setFlash(res, type, message) {
    const payload = encodeURIComponent(JSON.stringify({ type, message: String(message).slice(0, 500) }));
    res.cookie(FLASH_COOKIE, payload, { path: '/', httpOnly: true, sameSite: 'lax', secure: res.req.secure, maxAge: 60 * 1000 });
  }

  function middleware(req, res, next) {
    const cookies = getCookies(req);
    let csrf = cookies[CSRF_COOKIE];
    if (!csrf || !/^[a-f0-9]{64}$/.test(csrf)) {
      csrf = crypto.randomBytes(32).toString('hex');
      res.cookie(CSRF_COOKIE, csrf, {
        path: '/',
        httpOnly: false,
        sameSite: 'lax',
        secure: req.secure,
        maxAge: SESSION_SECONDS * 1000,
      });
    }
    res.locals.csrfToken = csrf;

    let flash = null;
    if (cookies[FLASH_COOKIE]) {
      try {
        const parsed = JSON.parse(cookies[FLASH_COOKIE]);
        if (parsed && typeof parsed.message === 'string') {
          flash = {
            type: parsed.type === 'error' ? 'error' : parsed.type === 'info' ? 'info' : 'success',
            message: parsed.message,
          };
        }
      } catch (_) {
        /* ignore malformed flash */
      }
      res.clearCookie(FLASH_COOKIE, { path: '/' });
    }
    res.locals.flash = flash;

    req.user = null;
    const token = cookies[SESSION_COOKIE];
    const data = verifyToken(token, secret);
    if (data) {
      const user = store.get('SELECT id, email, role, full_name, phone, status, created_at FROM users WHERE id = ?', [data.uid]);
      if (user && user.role === data.role && user.status === 'active') {
        req.user = user;
      } else {
        clearSession(req, res);
      }
    }
    res.locals.user = req.user;
    res.locals.currentPath = req.path;
    next();
  }

  function csrfProtection(req, res, next) {
    const cookieToken = getCookies(req)[CSRF_COOKIE];
    const submitted = (req.body && req.body._csrf) || req.get('x-csrf-token');
    if (!cookieToken || !submitted || !safeEqual(cookieToken, submitted)) {
      return res.status(403).render('error', {
        title: 'Request could not be verified',
        code: 403,
        heading: 'Session verification failed',
        message: 'Your form could not be verified. Please go back, refresh the page and try again.',
      });
    }
    return next();
  }

  function requireRole(...roles) {
    return function guard(req, res, next) {
      if (!req.user) {
        const next = req.method === 'GET' ? encodeURIComponent(req.originalUrl) : '';
        return res.redirect(`/login${next ? `?next=${next}` : ''}`);
      }
      if (!roles.includes(req.user.role)) {
        return res.status(403).render('error', {
          title: 'Access denied',
          code: 403,
          heading: 'Access denied',
          message: 'Your account does not have permission to open this area of AROZ WORKLINK.',
        });
      }
      return next();
    };
  }

  function redirectIfAuthenticated(req, res, next) {
    if (req.user) return res.redirect(dashboardFor(req.user.role));
    return next();
  }

  return {
    middleware,
    csrfProtection,
    requireRole,
    redirectIfAuthenticated,
    setSession,
    clearSession,
    setFlash,
    getCookies,
    dashboardFor,
  };
}

module.exports = {
  createAuth,
  parseCookies,
  verifyToken,
  createToken,
  dashboardFor,
  SESSION_COOKIE,
  CSRF_COOKIE,
  FLASH_COOKIE,
  SESSION_SECONDS,
};
