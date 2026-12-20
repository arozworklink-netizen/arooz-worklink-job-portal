'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');

const { Store } = require('./store');
const { createAuth, dashboardFor } = require('./lib/auth');
const v = require('./lib/validation');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const VIEWS_DIR = path.join(ROOT, 'views');
const MAX_CV_BYTES = 5 * 1024 * 1024;
const DUMMY_HASH = bcrypt.hashSync('aroz-worklink-dummy-password-7', 10);

const APP_STATUS_LABELS = Object.fromEntries(v.APP_STATUSES.map((s) => [s.value, s.label]));
const COMPANY_STATUS_LABELS = {
  draft: 'Draft',
  pending: 'Pending approval',
  approved: 'Approved employer',
  rejected: 'Needs changes',
};
const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Contract', 'Temporary'];
const COMPANY_SIZES = ['', '1–10 employees', '11–50 employees', '51–200 employees', '201–500 employees', '500+ employees'];

function nowSql() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(String(value).includes('T') ? value : `${String(value).replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return '—';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(String(value).includes('T') ? value : `${String(value).replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return '—';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${hh}:${mm} UTC`;
}

function formatSAR(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 'SAR —';
  return `SAR ${n.toLocaleString('en-US')}`;
}

function salaryRange(job) {
  return `${formatSAR(job.salary_min)} – ${formatSAR(job.salary_max)} / month`;
}

function intParam(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

function safeNext(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\') || trimmed.length > 300) return '';
  if (/[\r\n]/.test(trimmed)) return '';
  return trimmed;
}

function safeReturn(value, fallback) {
  return safeNext(value) || fallback;
}

function getOrCreateSecret(dataDir) {
  const file = path.join(dataDir, '.session-secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o750 });
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

function validateJobInput(body) {
  const values = {
    title: v.clean(body.title, 120),
    category: v.clean(body.category, 80),
    employment_type: v.clean(body.employment_type, 30) || 'Full-time',
    vacancies: v.clean(body.vacancies, 10) || '1',
    salary_min: v.clean(body.salary_min, 12),
    salary_max: v.clean(body.salary_max, 12),
    duty_hours: v.clean(body.duty_hours, 160),
    location: v.clean(body.location, 100),
    accommodation: v.clean(body.accommodation, 180),
    food: v.clean(body.food, 180),
    iqama_requirement: v.clean(body.iqama_requirement, 220),
    description: v.clean(body.description, 4000),
    requirements: v.clean(body.requirements, 2500),
    status: body.status === 'closed' ? 'closed' : 'open',
    company_id: intParam(body.company_id),
  };
  const errors = [];
  if (values.title.length < 3) errors.push('Position title must be at least 3 characters.');
  if (!v.JOB_CATEGORIES.includes(values.category)) errors.push('Select a valid job category.');
  if (!EMPLOYMENT_TYPES.includes(values.employment_type)) errors.push('Select a valid employment type.');
  const vacancies = v.positiveInt(values.vacancies);
  if (!vacancies || vacancies > 500) errors.push('Number of vacancies must be between 1 and 500.');
  const salaryMin = v.positiveInt(values.salary_min);
  const salaryMax = v.positiveInt(values.salary_max);
  if (!salaryMin || salaryMin > 1000000) errors.push('Enter a valid minimum monthly salary in SAR.');
  if (!salaryMax || salaryMax > 1000000) errors.push('Enter a valid maximum monthly salary in SAR.');
  if (salaryMin && salaryMax && salaryMax < salaryMin) errors.push('Maximum salary must be greater than or equal to minimum salary.');
  if (values.duty_hours.length < 2) errors.push('Duty hours are required.');
  if (values.location.length < 2) errors.push('Job location is required.');
  if (values.accommodation.length < 2) errors.push('Accommodation details are required.');
  if (values.food.length < 2) errors.push('Food provisions are required.');
  if (values.iqama_requirement.length < 2) errors.push('Iqama requirements are required.');
  if (values.description.length < 30) errors.push('Job description must be at least 30 characters.');

  return {
    values,
    data: {
      title: values.title,
      category: values.category,
      employment_type: values.employment_type,
      vacancies,
      salary_min: salaryMin,
      salary_max: salaryMax,
      duty_hours: values.duty_hours,
      location: values.location,
      accommodation: values.accommodation,
      food: values.food,
      iqama_requirement: values.iqama_requirement,
      description: values.description,
      requirements: values.requirements,
      status: values.status,
      company_id: values.company_id,
    },
    errors,
  };
}

function validateCompanyInput(body) {
  const values = {
    company_name: v.clean(body.company_name, 140),
    industry: v.clean(body.industry, 80),
    company_size: v.clean(body.company_size, 40),
    website: v.clean(body.website, 300),
    city: v.clean(body.city, 80),
    address: v.clean(body.address, 200),
    description: v.clean(body.description, 3000),
    contact_name: v.clean(body.contact_name, 100),
    contact_phone: v.clean(body.contact_phone, 25),
  };
  const errors = [];
  if (values.company_name.length < 2) errors.push('Company name must be at least 2 characters.');
  if (values.industry.length < 2) errors.push('Industry is required.');
  if (values.company_size && !COMPANY_SIZES.includes(values.company_size)) errors.push('Select a valid company size.');
  if (values.website && !v.isHttpUrl(values.website)) errors.push('Website must start with http:// or https://.');
  if (values.city.length < 2) errors.push('Company city is required.');
  if (values.description.length < 30) errors.push('Company description must be at least 30 characters.');
  if (values.contact_name.length < 2) errors.push('Contact name is required.');
  if (!values.contact_phone || !v.isPhone(values.contact_phone)) errors.push('Enter a valid contact phone number.');
  return { values, errors };
}

function profileCompletion(user, profile) {
  const checks = [
    Boolean(user.full_name),
    Boolean(user.phone),
    Boolean(profile && profile.nationality),
    Boolean(profile && profile.city),
    Boolean(profile && profile.category),
    Boolean(profile && profile.experience_years !== null && profile.experience_years !== undefined),
    Boolean(profile && profile.bio),
    Boolean(profile && profile.skills),
    Boolean(profile && profile.cv_path),
  ];
  return Math.round((checks.filter(Boolean).length / checks.length) * 100);
}

async function createPortal(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(ROOT, 'data');
  const store = options.store || (await new Store({ dataDir }).init());
  store.ensureDataDir = () => fs.mkdirSync(dataDir, { recursive: true, mode: 0o750 });
  const sessionSecret = options.sessionSecret || process.env.SESSION_SECRET || getOrCreateSecret(store.dataDir);
  const auth = createAuth({ store, secret: sessionSecret });

  if (options.adminEmail && options.adminPassword) {
    const email = v.normalizeEmail(options.adminEmail);
    const existing = store.get("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    const pwError = v.validatePassword(options.adminPassword);
    if (!existing && v.isEmail(email) && !pwError) {
      const hash = await bcrypt.hash(options.adminPassword, 12);
      store.run("INSERT INTO users (email, password_hash, role, full_name, phone, status) VALUES (?, ?, 'admin', 'AROZ WORKLINK Administrator', NULL, 'active')", [email, hash]);
    } else if (!existing) {
      console.warn('Admin bootstrap skipped: ADMIN_EMAIL must be a valid email and ADMIN_PASSWORD must be at least 8 characters with a letter and number.');
    }
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.set('views', VIEWS_DIR);
  app.set('view engine', 'ejs');
  app.locals.store = undefined;

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: null,
        },
      },
      crossOriginResourcePolicy: { policy: 'same-origin' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    })
  );

  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }));
  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use(auth.middleware);

  app.use((req, res, next) => {
    res.locals.formatSAR = formatSAR;
    res.locals.salaryRange = salaryRange;
    res.locals.formatDate = formatDate;
    res.locals.formatDateTime = formatDateTime;
    res.locals.appStatusLabel = (s) => APP_STATUS_LABELS[s] || s;
    res.locals.companyStatusLabel = (s) => COMPANY_STATUS_LABELS[s] || s;
    res.locals.categories = v.JOB_CATEGORIES;
    res.locals.appStatuses = v.APP_STATUSES;
    res.locals.employmentTypes = EMPLOYMENT_TYPES;
    res.locals.companySizes = COMPANY_SIZES;
    res.locals.currentPath = req.path;
    res.locals.adminBadges = null;
    if (req.user && req.user.role === 'admin') {
      res.locals.adminBadges = {
        pendingCompanies: store.get("SELECT COUNT(*) count FROM companies WHERE approval_status = 'pending'").count,
        newMessages: store.get("SELECT COUNT(*) count FROM contact_messages WHERE status = 'new'").count,
      };
    }
    next();
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).render('error', {
        title: 'Too many attempts',
        code: 429,
        heading: 'Please wait before trying again',
        message: 'Too many sign-in attempts were made from this connection. Please wait a few minutes and try again.',
      }),
  });

  const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).render('error', {
        title: 'Too many attempts',
        code: 429,
        heading: 'Please wait before trying again',
        message: 'Too many accounts were created from this connection. Please wait and try again later.',
      }),
  });

  const contactLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) =>
      res.status(429).render('error', {
        title: 'Too many messages',
        code: 429,
        heading: 'Please wait before sending another message',
        message: 'We received several messages from this connection. Please wait a few minutes before trying again.',
      }),
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_CV_BYTES, files: 1, fields: 10 },
  });

  function cvUpload(req, res, next) {
    upload.single('cv')(req, res, (err) => {
      if (err) {
        auth.setFlash(res, 'error', err.code === 'LIMIT_FILE_SIZE' ? 'Your CV must be 5 MB or smaller.' : 'The CV upload could not be processed. Please choose a PDF file and try again.');
        return res.redirect('/seeker/profile');
      }
      return next();
    });
  }

  function renderError(res, status, heading, message, title = 'Error') {
    return res.status(status).render('error', { title, code: status, heading, message });
  }

  function getSeekerProfile(userId) {
    return store.get('SELECT * FROM seeker_profiles WHERE user_id = ?', [userId]);
  }

  function getCompany(user) {
    let company = store.get('SELECT * FROM companies WHERE user_id = ?', [user.id]);
    if (!company) {
      const result = store.run(
        "INSERT INTO companies (user_id, company_name, contact_name, contact_phone, approval_status, created_at) VALUES (?, ?, ?, ?, 'draft', ?)",
        [user.id, user.full_name || 'New company', user.full_name || 'Company contact', user.phone || '', nowSql()]
      );
      company = store.get('SELECT * FROM companies WHERE id = ?', [result.id]);
    }
    return company;
  }

  function seekerStatusCounts(userId) {
    const counts = Object.fromEntries(v.APP_STATUSES.map((s) => [s.value, 0]));
    for (const row of store.all('SELECT status, COUNT(*) count FROM applications WHERE seeker_id = ? GROUP BY status', [userId])) {
      counts[row.status] = Number(row.count);
    }
    return counts;
  }

  function cleanupApplicationCvs(applicationRows) {
    for (const appRow of applicationRows) store.deleteCv(appRow.cv_path);
  }

  function canAccessApplication(user, applicationId) {
    const appRow = store.get(
      `SELECT a.*, j.company_id, c.user_id AS company_user_id
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       JOIN companies c ON c.id = j.company_id
       WHERE a.id = ?`,
      [applicationId]
    );
    if (!appRow) return null;
    if (user.role === 'admin') return appRow;
    if (user.role === 'seeker' && appRow.seeker_id === user.id) return appRow;
    if (user.role === 'company' && appRow.company_user_id === user.id) return appRow;
    return null;
  }

  function fetchApplicationDetail(applicationId) {
    const application = store.get(
      `SELECT a.*, j.title AS job_title, j.location AS job_location, j.salary_min, j.salary_max,
              j.status AS job_status, j.company_id, c.company_name, c.user_id AS company_user_id,
              u.full_name AS applicant_name, u.email AS applicant_email, u.phone AS applicant_phone,
              p.nationality, p.city AS applicant_city, p.category AS applicant_category,
              p.experience_years, p.bio, p.skills, p.cv_name AS profile_cv_name
       FROM applications a
       JOIN jobs j ON j.id = a.job_id
       JOIN companies c ON c.id = j.company_id
       JOIN users u ON u.id = a.seeker_id
       LEFT JOIN seeker_profiles p ON p.user_id = a.seeker_id
       WHERE a.id = ?`,
      [applicationId]
    );
    if (!application) return null;
    const history = store.all('SELECT * FROM status_history WHERE application_id = ? ORDER BY created_at ASC, id ASC', [applicationId]);
    return { application, history };
  }

  // ---------------------------------------------------------------- public
  app.get('/healthz', (req, res) => res.json({ ok: true, app: 'AROZ WORKLINK' }));

  app.get('/', (req, res) => {
    const openJobs = store.all(
      `SELECT j.*, c.company_name, c.industry, c.city AS company_city
       FROM jobs j JOIN companies c ON c.id = j.company_id
       WHERE j.status = 'open' AND c.approval_status = 'approved'
       ORDER BY j.created_at DESC, j.id DESC LIMIT 6`
    );
    const stats = {
      jobs: store.get("SELECT COUNT(*) count FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.status = 'open' AND c.approval_status = 'approved'").count,
      companies: store.get("SELECT COUNT(*) count FROM companies WHERE approval_status = 'approved'").count,
      seekers: store.get("SELECT COUNT(*) count FROM users WHERE role = 'seeker' AND status = 'active'").count,
      applications: store.get('SELECT COUNT(*) count FROM applications').count,
    };
    const sectors = store.all(
      `SELECT j.category, COUNT(*) count
       FROM jobs j JOIN companies c ON c.id = j.company_id
       WHERE j.status = 'open' AND c.approval_status = 'approved'
       GROUP BY j.category ORDER BY count DESC, j.category ASC LIMIT 8`
    );
    res.render('home', {
      title: 'Recruitment & Employment in Saudi Arabia',
      openJobs,
      stats,
      sectors,
      bodyClass: 'page-home',
    });
  });

  app.get('/about', (req, res) => {
    const stats = {
      jobs: store.get("SELECT COUNT(*) count FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.status = 'open' AND c.approval_status = 'approved'").count,
      companies: store.get("SELECT COUNT(*) count FROM companies WHERE approval_status = 'approved'").count,
      seekers: store.get("SELECT COUNT(*) count FROM users WHERE role = 'seeker' AND status = 'active'").count,
    };
    res.render('about', { title: 'About Us', stats });
  });

  app.get('/jobs', (req, res) => {
    const q = v.clean(req.query.q, 80);
    const category = v.JOB_CATEGORIES.includes(String(req.query.category || '')) ? String(req.query.category) : '';
    const location = v.clean(req.query.location, 80);
    const perPage = 8;
    const where = ["j.status = 'open'", "c.approval_status = 'approved'"];
    const params = [];
    if (q) {
      const like = `%${q}%`;
      where.push('(j.title LIKE ? OR j.description LIKE ? OR c.company_name LIKE ? OR j.category LIKE ?)');
      params.push(like, like, like, like);
    }
    if (category) {
      where.push('j.category = ?');
      params.push(category);
    }
    if (location) {
      const like = `%${location}%`;
      where.push('(j.location LIKE ? OR c.city LIKE ?)');
      params.push(like, like);
    }
    const whereSql = where.join(' AND ');
    const total = store.get(`SELECT COUNT(*) count FROM jobs j JOIN companies c ON c.id = j.company_id WHERE ${whereSql}`, params).count;
    const totalPages = Math.max(1, Math.ceil(total / perPage));
    const page = Math.min(Math.max(1, intParam(req.query.page) || 1), totalPages);
    const jobs = store.all(
      `SELECT j.*, c.company_name, c.industry, c.city AS company_city
       FROM jobs j JOIN companies c ON c.id = j.company_id
       WHERE ${whereSql}
       ORDER BY j.created_at DESC, j.id DESC LIMIT ? OFFSET ?`,
      [...params, perPage, (page - 1) * perPage]
    );
    const pageUrl = (n) => {
      const sp = new URLSearchParams();
      if (q) sp.set('q', q);
      if (category) sp.set('category', category);
      if (location) sp.set('location', location);
      sp.set('page', String(n));
      return `/jobs?${sp.toString()}`;
    };
    res.render('jobs', { title: 'All Jobs', jobs, total, page, totalPages, q, category, location, pageUrl });
  });

  app.get('/jobs/:id', (req, res) => {
    const id = intParam(req.params.id);
    const job = id
      ? store.get(
          `SELECT j.*, c.company_name, c.industry, c.company_size, c.website, c.city AS company_city,
                  c.description AS company_description, c.approval_status
           FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = ?`,
          [id]
        )
      : null;
    if (!job || job.approval_status !== 'approved') {
      return renderError(res, 404, 'Vacancy not found', 'This vacancy does not exist or is no longer available.', 'Vacancy not found');
    }
    let application = null;
    let profile = null;
    if (req.user && req.user.role === 'seeker') {
      profile = getSeekerProfile(req.user.id);
      application = store.get('SELECT id, status, created_at FROM applications WHERE job_id = ? AND seeker_id = ?', [job.id, req.user.id]);
    }
    const related = store.all(
      `SELECT j.*, c.company_name FROM jobs j JOIN companies c ON c.id = j.company_id
       WHERE j.status = 'open' AND c.approval_status = 'approved' AND j.category = ? AND j.id != ?
       ORDER BY j.created_at DESC LIMIT 3`,
      [job.category, job.id]
    );
    res.render('job-details', {
      title: job.title,
      job,
      application,
      profile,
      related,
      hasCv: Boolean(profile && profile.cv_path && store.cvPath(profile.cv_path)),
    });
  });

  app.post('/jobs/:id/apply', auth.requireRole('seeker'), auth.csrfProtection, (req, res) => {
    const jobId = intParam(req.params.id);
    const job = jobId
      ? store.get(
          `SELECT j.*, c.approval_status, c.company_name FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.id = ?`,
          [jobId]
        )
      : null;
    if (!job || job.approval_status !== 'approved' || job.status !== 'open') {
      auth.setFlash(res, 'error', 'This vacancy is no longer accepting applications.');
      return res.redirect(jobId ? `/jobs/${jobId}` : '/jobs');
    }
    const existing = store.get('SELECT id FROM applications WHERE job_id = ? AND seeker_id = ?', [job.id, req.user.id]);
    if (existing) {
      auth.setFlash(res, 'info', 'You have already applied for this vacancy.');
      return res.redirect(`/seeker/applications/${existing.id}`);
    }
    const profile = getSeekerProfile(req.user.id);
    if (!profile || !profile.cv_path || !store.cvPath(profile.cv_path)) {
      auth.setFlash(res, 'error', 'Upload your PDF CV in your profile before applying for a vacancy.');
      return res.redirect('/seeker/profile');
    }
    const coverLetter = v.clean(req.body.cover_letter, 3000);
    if (coverLetter.length > 0 && coverLetter.length < 20) {
      auth.setFlash(res, 'error', 'Your cover note should be at least 20 characters, or left empty.');
      return res.redirect(`/jobs/${job.id}`);
    }
    const copied = store.copyCv(profile.cv_path);
    if (!copied) {
      auth.setFlash(res, 'error', 'We could not attach your CV. Please upload your PDF CV again in your profile.');
      return res.redirect('/seeker/profile');
    }
    const now = nowSql();
    try {
      const result = store.run(
        `INSERT INTO applications (job_id, seeker_id, cover_letter, cv_path, cv_name, status, created_at, updated_at, status_updated_at)
         VALUES (?, ?, ?, ?, ?, 'submitted', ?, ?, ?)`,
        [job.id, req.user.id, coverLetter, copied, profile.cv_name || 'CV.pdf', now, now, now]
      );
      store.run('INSERT INTO status_history (application_id, status, note, changed_by, created_at) VALUES (?, ?, ?, ?, ?)', [result.id, 'submitted', 'Application submitted', req.user.id, now]);
      auth.setFlash(res, 'success', 'Application submitted. You can track its progress from your dashboard.');
      return res.redirect(`/seeker/applications/${result.id}`);
    } catch (err) {
      store.deleteCv(copied);
      if (String(err && err.message).includes('UNIQUE')) {
        auth.setFlash(res, 'info', 'You have already applied for this vacancy.');
        return res.redirect('/seeker/applications');
      }
      throw err;
    }
  });

  // ---------------------------------------------------------------- auth
  app.get('/login', auth.redirectIfAuthenticated, (req, res) => {
    res.render('login', { title: 'Login', email: '', next: safeNext(req.query.next), errors: [] });
  });

  app.post('/login', loginLimiter, auth.csrfProtection, async (req, res) => {
    const email = v.normalizeEmail(req.body.email);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const next = safeNext(req.body.next);
    if (!v.isEmail(email) || !password) {
      return res.status(400).render('login', { title: 'Login', email, next, errors: ['Enter your email address and password.'] });
    }
    const user = store.get('SELECT * FROM users WHERE email = ?', [email]);
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) {
      return res.status(401).render('login', { title: 'Login', email, next, errors: ['The email address or password is incorrect.'] });
    }
    if (user.status !== 'active') {
      return res.status(403).render('login', { title: 'Login', email, next, errors: ['This account has been suspended. Please contact the AROZ WORKLINK administrator.'] });
    }
    auth.setSession(req, res, user);
    auth.setFlash(res, 'success', `Welcome back, ${user.full_name.split(' ')[0]}.`);
    return res.redirect(next || dashboardFor(user.role));
  });

  app.get('/register', auth.redirectIfAuthenticated, (req, res) => {
    const role = req.query.role === 'company' ? 'company' : 'seeker';
    res.render('register', { title: 'Create an account', role, form: {}, errors: [] });
  });

  app.post('/register', registerLimiter, auth.csrfProtection, async (req, res) => {
    const role = req.body.role === 'company' ? 'company' : 'seeker';
    const email = v.normalizeEmail(req.body.email);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const confirm = typeof req.body.confirm_password === 'string' ? req.body.confirm_password : '';
    const phone = v.clean(req.body.phone, 25);
    const fullName = v.clean(req.body.full_name, 100);
    const companyName = v.clean(req.body.company_name, 140);
    const form = { full_name: fullName, company_name: companyName, email, phone };
    const errors = [];
    if (!v.isEmail(email)) errors.push('Enter a valid email address.');
    if (!v.isPhone(phone) || phone.length < 7) errors.push('Enter a valid phone number.');
    const pwError = v.validatePassword(password);
    if (pwError) errors.push(pwError);
    if (password !== confirm) errors.push('The passwords do not match.');
    if (role === 'company') {
      if (companyName.length < 2) errors.push('Enter your company name.');
    } else if (fullName.length < 2) {
      errors.push('Enter your full name.');
    }
    if (errors.length === 0 && store.get('SELECT id FROM users WHERE email = ?', [email])) {
      errors.push('An account already exists with this email address.');
    }
    if (errors.length) {
      return res.status(400).render('register', { title: 'Create an account', role, form, errors });
    }
    const hash = await bcrypt.hash(password, 12);
    const now = nowSql();
    try {
      const userResult = store.run(
        'INSERT INTO users (email, password_hash, role, full_name, phone, status, created_at) VALUES (?, ?, ?, ?, ?, \'active\', ?)',
        [email, hash, role, role === 'company' ? companyName : fullName, phone, now]
      );
      if (role === 'company') {
        store.run(
          "INSERT INTO companies (user_id, company_name, contact_name, contact_phone, approval_status, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, ?)",
          [userResult.id, companyName, fullName || companyName, phone, now, now]
        );
      } else {
        store.run('INSERT INTO seeker_profiles (user_id, experience_years, updated_at) VALUES (?, 0, ?)', [userResult.id, now]);
      }
      auth.setSession(req, res, { id: userResult.id, role });
      if (role === 'company') {
        auth.setFlash(res, 'success', 'Company account created. Complete your company profile and submit it for approval.');
      } else {
        auth.setFlash(res, 'success', 'Welcome to AROZ WORKLINK. Complete your profile and upload your CV to start applying.');
      }
      return res.redirect(dashboardFor(role));
    } catch (err) {
      if (String(err && err.message).includes('UNIQUE')) {
        return res.status(400).render('register', { title: 'Create an account', role, form, errors: ['An account already exists with this email address.'] });
      }
      throw err;
    }
  });

  app.post('/logout', auth.csrfProtection, (req, res) => {
    auth.clearSession(req, res);
    auth.setFlash(res, 'info', 'You have been signed out.');
    res.redirect('/');
  });

  // ---------------------------------------------------------------- contact
  app.get('/contact', (req, res) => {
    res.render('contact', { title: 'Contact Us', form: {}, errors: [] });
  });

  app.post('/contact', contactLimiter, auth.csrfProtection, (req, res) => {
    const values = {
      name: v.clean(req.body.name, 80),
      email: v.normalizeEmail(req.body.email),
      phone: v.clean(req.body.phone, 25),
      subject: v.clean(req.body.subject, 120),
      message: v.clean(req.body.message, 2000),
    };
    const errors = [];
    if (values.name.length < 2) errors.push('Enter your name.');
    if (!v.isEmail(values.email)) errors.push('Enter a valid email address.');
    if (!v.isPhone(values.phone)) errors.push('Enter a valid phone number.');
    if (values.subject.length < 3) errors.push('Enter a subject.');
    if (values.message.length < 20) errors.push('Your message must be at least 20 characters.');
    if (errors.length) {
      return res.status(400).render('contact', { title: 'Contact Us', form: values, errors });
    }
    store.run('INSERT INTO contact_messages (name, email, phone, subject, message, status, created_at) VALUES (?, ?, ?, ?, ?, \'new\', ?)', [values.name, values.email, values.phone, values.subject, values.message, nowSql()]);
    auth.setFlash(res, 'success', 'Thank you. Your message has been received by the AROZ WORKLINK team.');
    res.redirect('/contact');
  });

  // ---------------------------------------------------------------- secure CV access
  app.get('/secure/profile-cv', auth.requireRole('seeker'), (req, res) => {
    const profile = getSeekerProfile(req.user.id);
    const full = profile && store.cvPath(profile.cv_path);
    if (!full) return renderError(res, 404, 'CV not found', 'You have not uploaded a CV yet.', 'CV not found');
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('application/pdf');
    res.set('Content-Disposition', `inline; filename="${profile.cv_name || 'AROZ-CV.pdf'}"`);
    res.sendFile(full);
  });

  app.get('/secure/profile-cv/:seekerId', auth.requireRole('admin'), (req, res) => {
    const seekerId = intParam(req.params.seekerId);
    const profile = seekerId ? getSeekerProfile(seekerId) : null;
    const full = profile && store.cvPath(profile.cv_path);
    if (!full) return renderError(res, 404, 'CV not found', 'This job seeker has not uploaded a CV.', 'CV not found');
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('application/pdf');
    res.set('Content-Disposition', `inline; filename="${profile.cv_name || 'AROZ-CV.pdf'}"`);
    res.sendFile(full);
  });

  app.get('/secure/cv/:applicationId', (req, res) => {
    if (!req.user) return renderError(res, 403, 'Private document', 'Applicant CVs are private and available only to the applicant, the hiring company, and portal administrators.', 'Private document');
    const applicationId = intParam(req.params.applicationId);
    const appRow = applicationId ? canAccessApplication(req.user, applicationId) : null;
    if (!appRow) return renderError(res, 403, 'Private document', 'You do not have permission to view this CV.', 'Private document');
    const full = store.cvPath(appRow.cv_path);
    if (!full) return renderError(res, 404, 'CV not found', 'The stored CV for this application could not be found.', 'CV not found');
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('application/pdf');
    res.set('Content-Disposition', `inline; filename="${String(appRow.cv_name || 'Applicant-CV.pdf').replace(/["\r\n]/g, '')}"`);
    res.sendFile(full);
  });

  // ---------------------------------------------------------------- job seeker
  app.get('/seeker', auth.requireRole('seeker'), (req, res) => {
    const profile = getSeekerProfile(req.user.id);
    const counts = seekerStatusCounts(req.user.id);
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const recent = store.all(
      `SELECT a.id, a.status, a.created_at, j.title, j.location, c.company_name, j.id AS job_id
       FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
       WHERE a.seeker_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 5`,
      [req.user.id]
    );
    res.render('seeker/dashboard', {
      title: 'Job Seeker Dashboard',
      active: 'overview',
      profile,
      counts,
      total,
      recent,
      completion: profileCompletion(req.user, profile),
      hasCv: Boolean(profile && profile.cv_path && store.cvPath(profile.cv_path)),
    });
  });

  app.get('/seeker/profile', auth.requireRole('seeker'), (req, res) => {
    const profile = getSeekerProfile(req.user.id) || {};
    res.render('seeker/profile', {
      title: 'My Profile',
      active: 'profile',
      errors: [],
      form: {
        full_name: req.user.full_name || '',
        phone: req.user.phone || '',
        nationality: profile.nationality || '',
        city: profile.city || '',
        category: profile.category || '',
        experience_years: profile.experience_years ?? 0,
        bio: profile.bio || '',
        skills: profile.skills || '',
      },
      profile,
      hasCv: Boolean(profile.cv_path && store.cvPath(profile.cv_path)),
    });
  });

  app.post('/seeker/profile', auth.requireRole('seeker'), auth.csrfProtection, (req, res) => {
    const values = {
      full_name: v.clean(req.body.full_name, 100),
      phone: v.clean(req.body.phone, 25),
      nationality: v.clean(req.body.nationality, 60),
      city: v.clean(req.body.city, 80),
      category: v.clean(req.body.category, 80),
      experience_years: v.clean(req.body.experience_years, 3),
      bio: v.clean(req.body.bio, 2000),
      skills: v.clean(req.body.skills, 1000),
    };
    const errors = [];
    if (values.full_name.length < 2) errors.push('Full name is required.');
    if (!values.phone || !v.isPhone(values.phone)) errors.push('Enter a valid phone number.');
    if (values.nationality.length < 2) errors.push('Nationality is required.');
    if (values.city.length < 2) errors.push('City is required.');
    if (values.category && !v.JOB_CATEGORIES.includes(values.category)) errors.push('Select a valid preferred job category.');
    const years = v.nonNegativeInt(values.experience_years);
    if (years === null || years > 70) errors.push('Years of experience must be between 0 and 70.');
    if (values.bio.length > 2000) errors.push('Professional summary must be 2000 characters or fewer.');
    if (values.skills.length > 1000) errors.push('Skills must be 1000 characters or fewer.');
    const profile = getSeekerProfile(req.user.id);
    const hasCv = Boolean(profile && profile.cv_path && store.cvPath(profile.cv_path));
    if (errors.length) {
      return res.status(400).render('seeker/profile', {
        title: 'My Profile',
        active: 'profile',
        errors,
        form: values,
        profile: profile || {},
        hasCv,
      });
    }
    const now = nowSql();
    store.run('UPDATE users SET full_name = ?, phone = ? WHERE id = ?', [values.full_name, values.phone, req.user.id]);
    if (profile) {
      store.run(
        'UPDATE seeker_profiles SET nationality = ?, city = ?, category = ?, experience_years = ?, bio = ?, skills = ?, updated_at = ? WHERE user_id = ?',
        [values.nationality, values.city, values.category || '', years, values.bio, values.skills, now, req.user.id]
      );
    } else {
      store.run(
        'INSERT INTO seeker_profiles (user_id, nationality, city, category, experience_years, bio, skills, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [req.user.id, values.nationality, values.city, values.category || '', years, values.bio, values.skills, now]
      );
    }
    auth.setFlash(res, 'success', 'Your profile has been saved.');
    res.redirect('/seeker/profile');
  });

  app.post('/seeker/cv', auth.requireRole('seeker'), cvUpload, auth.csrfProtection, (req, res) => {
    if (!req.file || !v.isPdfBuffer(req.file.buffer)) {
      auth.setFlash(res, 'error', 'Please choose a valid PDF CV (maximum 5 MB).');
      return res.redirect('/seeker/profile');
    }
    const profile = getSeekerProfile(req.user.id);
    const saved = store.saveCv(req.file.buffer, req.file.originalname);
    const now = nowSql();
    if (profile) {
      const old = profile.cv_path;
      store.run('UPDATE seeker_profiles SET cv_path = ?, cv_name = ?, cv_size = ?, updated_at = ? WHERE user_id = ?', [saved.storedName, saved.originalName, saved.size, now, req.user.id]);
      if (old && old !== saved.storedName) store.deleteCv(old);
    } else {
      store.run('INSERT INTO seeker_profiles (user_id, experience_years, cv_path, cv_name, cv_size, updated_at) VALUES (?, 0, ?, ?, ?, ?)', [req.user.id, saved.storedName, saved.originalName, saved.size, now]);
    }
    auth.setFlash(res, 'success', 'Your PDF CV has been uploaded securely. It is never shown publicly.');
    res.redirect('/seeker/profile');
  });

  app.get('/seeker/applications', auth.requireRole('seeker'), (req, res) => {
    const filter = v.APP_STATUSES.some((s) => s.value === req.query.status) ? req.query.status : '';
    const params = [req.user.id];
    let where = 'a.seeker_id = ?';
    if (filter) {
      where += ' AND a.status = ?';
      params.push(filter);
    }
    const applications = store.all(
      `SELECT a.id, a.status, a.created_at, a.updated_at, j.title, j.location, j.id AS job_id,
              j.salary_min, j.salary_max, c.company_name
       FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
       WHERE ${where} ORDER BY a.created_at DESC, a.id DESC`,
      params
    );
    res.render('seeker/applications', {
      title: 'My Applications',
      active: 'applications',
      applications,
      filter,
      counts: seekerStatusCounts(req.user.id),
    });
  });

  app.get('/seeker/applications/:id', auth.requireRole('seeker'), (req, res) => {
    const id = intParam(req.params.id);
    const detail = id && canAccessApplication(req.user, id) ? fetchApplicationDetail(id) : null;
    if (!detail || detail.application.seeker_id !== req.user.id) {
      return renderError(res, 404, 'Application not found', 'This application does not exist or is not linked to your account.', 'Application not found');
    }
    res.render('seeker/application', { title: 'Application Details', active: 'applications', ...detail, hasCv: Boolean(store.cvPath(detail.application.cv_path)) });
  });

  // ---------------------------------------------------------------- company
  app.get('/company', auth.requireRole('company'), (req, res) => {
    const company = getCompany(req.user);
    const jobs = store.all(
      `SELECT j.*, (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id) AS applicant_count,
              (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id AND a.status = 'submitted') AS new_count
       FROM jobs j WHERE j.company_id = ? ORDER BY j.created_at DESC, j.id DESC`,
      [company.id]
    );
    const counts = Object.fromEntries(v.APP_STATUSES.map((s) => [s.value, 0]));
    for (const row of store.all('SELECT a.status, COUNT(*) count FROM applications a JOIN jobs j ON j.id = a.job_id WHERE j.company_id = ? GROUP BY a.status', [company.id])) {
      counts[row.status] = Number(row.count);
    }
    const totalApplicants = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const recent = store.all(
      `SELECT a.id, a.status, a.created_at, u.full_name AS applicant_name, j.title AS job_title
       FROM applications a JOIN jobs j ON j.id = a.job_id JOIN users u ON u.id = a.seeker_id
       WHERE j.company_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 5`,
      [company.id]
    );
    res.render('company/dashboard', {
      title: 'Company Dashboard',
      active: 'overview',
      company,
      jobs,
      counts,
      totalApplicants,
      recent,
      openJobs: jobs.filter((j) => j.status === 'open').length,
    });
  });

  app.get('/company/profile', auth.requireRole('company'), (req, res) => {
    const company = getCompany(req.user);
    res.render('company/profile', { title: 'Company Profile', active: 'profile', company, form: company, errors: [] });
  });

  app.post('/company/profile', auth.requireRole('company'), auth.csrfProtection, (req, res) => {
    const company = getCompany(req.user);
    const { values, errors } = validateCompanyInput(req.body);
    const action = req.body.action === 'submit' ? 'submit' : 'save';
    if (errors.length) {
      return res.status(400).render('company/profile', {
        title: 'Company Profile',
        active: 'profile',
        company,
        form: { ...company, ...values },
        errors,
      });
    }
    const now = nowSql();
    let status = company.approval_status;
    let submittedAt = company.submitted_at;
    let reviewNote = company.review_note;
    let reviewedAt = company.reviewed_at;
    if (action === 'submit' && (status === 'draft' || status === 'rejected')) {
      status = 'pending';
      submittedAt = now;
      reviewNote = null;
      reviewedAt = null;
    }
    store.run(
      `UPDATE companies SET company_name = ?, industry = ?, company_size = ?, website = ?, city = ?, address = ?,
       description = ?, contact_name = ?, contact_phone = ?, approval_status = ?, review_note = ?, submitted_at = ?,
       reviewed_at = ?, updated_at = ? WHERE id = ?`,
      [values.company_name, values.industry, values.company_size || '', values.website, values.city, values.address, values.description, values.contact_name, values.contact_phone, status, reviewNote, submittedAt, reviewedAt, now, company.id]
    );
    store.run('UPDATE users SET full_name = ?, phone = ? WHERE id = ?', [values.contact_name, values.contact_phone, req.user.id]);
    if (action === 'submit' && status === 'pending') {
      auth.setFlash(res, 'success', 'Company profile submitted for admin approval. You will be able to post vacancies once approved.');
    } else {
      auth.setFlash(res, 'success', 'Company profile saved.');
    }
    res.redirect('/company/profile');
  });

  app.get('/company/jobs/new', auth.requireRole('company'), (req, res) => {
    const company = getCompany(req.user);
    if (company.approval_status !== 'approved') {
      auth.setFlash(res, 'info', 'Your company must be approved by an administrator before you can post vacancies.');
      return res.redirect('/company/profile');
    }
    res.render('company/job-form', {
      title: 'Post a Vacancy',
      active: 'jobs',
      company,
      form: { employment_type: 'Full-time', vacancies: 1, status: 'open' },
      errors: [],
      actionUrl: '/company/jobs',
      isAdmin: false,
    });
  });

  app.post('/company/jobs', auth.requireRole('company'), auth.csrfProtection, (req, res) => {
    const company = getCompany(req.user);
    if (company.approval_status !== 'approved') {
      auth.setFlash(res, 'info', 'Your company must be approved by an administrator before you can post vacancies.');
      return res.redirect('/company/profile');
    }
    const { values, data, errors } = validateJobInput(req.body);
    if (errors.length) {
      return res.status(400).render('company/job-form', {
        title: 'Post a Vacancy',
        active: 'jobs',
        company,
        form: values,
        errors,
        actionUrl: '/company/jobs',
        isAdmin: false,
      });
    }
    const now = nowSql();
    const result = store.run(
      `INSERT INTO jobs (company_id, title, category, description, requirements, salary_min, salary_max, duty_hours, location, accommodation, food, iqama_requirement, vacancies, employment_type, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      [company.id, data.title, data.category, data.description, data.requirements, data.salary_min, data.salary_max, data.duty_hours, data.location, data.accommodation, data.food, data.iqama_requirement, data.vacancies, data.employment_type, now, now]
    );
    auth.setFlash(res, 'success', 'Vacancy published and is now live on AROZ WORKLINK.');
    res.redirect(`/jobs/${result.id}`);
  });

  app.get('/company/jobs/:id/edit', auth.requireRole('company'), (req, res) => {
    const company = getCompany(req.user);
    const jobId = intParam(req.params.id);
    const job = jobId ? store.get('SELECT * FROM jobs WHERE id = ? AND company_id = ?', [jobId, company.id]) : null;
    if (!job) return renderError(res, 404, 'Vacancy not found', 'This vacancy does not belong to your company.', 'Vacancy not found');
    if (company.approval_status !== 'approved') {
      auth.setFlash(res, 'info', 'Your company must be approved by an administrator to manage vacancies.');
      return res.redirect('/company/profile');
    }
    res.render('company/job-form', { title: 'Edit Vacancy', active: 'jobs', company, form: job, errors: [], actionUrl: `/company/jobs/${job.id}`, isAdmin: false });
  });

  app.post('/company/jobs/:id', auth.requireRole('company'), auth.csrfProtection, (req, res) => {
    const company = getCompany(req.user);
    const jobId = intParam(req.params.id);
    const job = jobId ? store.get('SELECT * FROM jobs WHERE id = ? AND company_id = ?', [jobId, company.id]) : null;
    if (!job) return renderError(res, 404, 'Vacancy not found', 'This vacancy does not belong to your company.', 'Vacancy not found');
    if (company.approval_status !== 'approved') {
      auth.setFlash(res, 'info', 'Your company must be approved by an administrator to manage vacancies.');
      return res.redirect('/company/profile');
    }
    const { values, data, errors } = validateJobInput(req.body);
    if (errors.length) {
      return res.status(400).render('company/job-form', {
        title: 'Edit Vacancy',
        active: 'jobs',
        company,
        form: { ...values, id: job.id },
        errors,
        actionUrl: `/company/jobs/${job.id}`,
        isAdmin: false,
      });
    }
    store.run(
      `UPDATE jobs SET title = ?, category = ?, description = ?, requirements = ?, salary_min = ?, salary_max = ?,
       duty_hours = ?, location = ?, accommodation = ?, food = ?, iqama_requirement = ?, vacancies = ?,
       employment_type = ?, updated_at = ? WHERE id = ? AND company_id = ?`,
      [data.title, data.category, data.description, data.requirements, data.salary_min, data.salary_max, data.duty_hours, data.location, data.accommodation, data.food, data.iqama_requirement, data.vacancies, data.employment_type, nowSql(), job.id, company.id]
    );
    auth.setFlash(res, 'success', 'Vacancy updated.');
    res.redirect('/company');
  });

  app.post('/company/jobs/:id/status', auth.requireRole('company'), auth.csrfProtection, (req, res) => {
    const company = getCompany(req.user);
    const jobId = intParam(req.params.id);
    const job = jobId ? store.get('SELECT id, status FROM jobs WHERE id = ? AND company_id = ?', [jobId, company.id]) : null;
    if (!job) return renderError(res, 404, 'Vacancy not found', 'This vacancy does not belong to your company.', 'Vacancy not found');
    const next = job.status === 'open' ? 'closed' : 'open';
    store.run('UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?', [next, nowSql(), job.id]);
    auth.setFlash(res, 'success', next === 'open' ? 'Vacancy reopened.' : 'Vacancy closed to new applications.');
    res.redirect('/company');
  });

  app.post('/company/jobs/:id/delete', auth.requireRole('company'), auth.csrfProtection, (req, res) => {
    const company = getCompany(req.user);
    const jobId = intParam(req.params.id);
    const job = jobId ? store.get('SELECT id FROM jobs WHERE id = ? AND company_id = ?', [jobId, company.id]) : null;
    if (!job) return renderError(res, 404, 'Vacancy not found', 'This vacancy does not belong to your company.', 'Vacancy not found');
    const apps = store.all('SELECT cv_path FROM applications WHERE job_id = ?', [job.id]);
    store.run('DELETE FROM jobs WHERE id = ?', [job.id]);
    cleanupApplicationCvs(apps);
    auth.setFlash(res, 'success', 'Vacancy and its applications were deleted.');
    res.redirect('/company');
  });

  app.get('/company/applicants', auth.requireRole('company'), (req, res) => {
    const company = getCompany(req.user);
    const jobFilter = intParam(req.query.job_id);
    const statusFilter = v.APP_STATUSES.some((s) => s.value === req.query.status) ? req.query.status : '';
    const where = ['j.company_id = ?'];
    const params = [company.id];
    if (jobFilter) {
      where.push('j.id = ?');
      params.push(jobFilter);
    }
    if (statusFilter) {
      where.push('a.status = ?');
      params.push(statusFilter);
    }
    const applicants = store.all(
      `SELECT a.id, a.status, a.created_at, a.updated_at, a.cover_letter, a.cv_name,
              j.title AS job_title, j.id AS job_id, u.full_name AS applicant_name, u.email AS applicant_email, u.phone AS applicant_phone,
              p.nationality, p.city, p.experience_years, p.skills
       FROM applications a JOIN jobs j ON j.id = a.job_id JOIN users u ON u.id = a.seeker_id
       LEFT JOIN seeker_profiles p ON p.user_id = a.seeker_id
       WHERE ${where.join(' AND ')} ORDER BY a.created_at DESC, a.id DESC`,
      params
    );
    const jobs = store.all('SELECT id, title FROM jobs WHERE company_id = ? ORDER BY created_at DESC', [company.id]);
    res.render('company/applicants', {
      title: 'Applicants',
      active: 'applicants',
      company,
      applicants,
      jobs,
      jobFilter,
      statusFilter,
    });
  });

  app.get('/company/applications/:id', auth.requireRole('company'), (req, res) => {
    const id = intParam(req.params.id);
    const access = id ? canAccessApplication(req.user, id) : null;
    if (!access || access.company_user_id !== req.user.id) {
      return renderError(res, 404, 'Applicant not found', 'This applicant does not belong to one of your vacancies.', 'Applicant not found');
    }
    const detail = fetchApplicationDetail(id);
    res.render('company/application', {
      title: 'Review Applicant',
      active: 'applicants',
      ...detail,
      actionUrl: `/company/applications/${id}/status`,
      backUrl: `/company/applicants${access.job_id ? `?job_id=${access.job_id}` : ''}`,
      hasCv: Boolean(store.cvPath(detail.application.cv_path)),
    });
  });

  app.post('/company/applications/:id/status', auth.requireRole('company'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const access = id ? canAccessApplication(req.user, id) : null;
    if (!access || access.company_user_id !== req.user.id) {
      return renderError(res, 404, 'Applicant not found', 'This applicant does not belong to one of your vacancies.', 'Applicant not found');
    }
    const status = String(req.body.status || '');
    if (!v.APP_STATUSES.some((s) => s.value === status)) {
      auth.setFlash(res, 'error', 'Select a valid application status.');
      return res.redirect(`/company/applications/${id}`);
    }
    const note = v.clean(req.body.company_note, 1000);
    const now = nowSql();
    store.run('UPDATE applications SET status = ?, company_note = ?, status_updated_at = ?, updated_at = ? WHERE id = ?', [status, note, now, now, id]);
    if (status !== access.status) {
      store.run('INSERT INTO status_history (application_id, status, note, changed_by, created_at) VALUES (?, ?, ?, ?, ?)', [id, status, note || null, req.user.id, now]);
    }
    auth.setFlash(res, 'success', `Applicant status updated to “${APP_STATUS_LABELS[status]}”.`);
    res.redirect(`/company/applications/${id}`);
  });

  // ---------------------------------------------------------------- admin
  app.get('/admin', auth.requireRole('admin'), (req, res) => {
    const stats = {
      seekers: store.get("SELECT COUNT(*) count FROM users WHERE role = 'seeker'").count,
      companies: store.get('SELECT COUNT(*) count FROM companies').count,
      pendingCompanies: store.get("SELECT COUNT(*) count FROM companies WHERE approval_status = 'pending'").count,
      jobs: store.get('SELECT COUNT(*) count FROM jobs').count,
      openJobs: store.get("SELECT COUNT(*) count FROM jobs WHERE status = 'open'").count,
      applications: store.get('SELECT COUNT(*) count FROM applications').count,
      newApplications: store.get("SELECT COUNT(*) count FROM applications WHERE status = 'submitted'").count,
      newMessages: store.get("SELECT COUNT(*) count FROM contact_messages WHERE status = 'new'").count,
    };
    const pendingCompanies = store.all(
      `SELECT c.*, u.email AS contact_email FROM companies c JOIN users u ON u.id = c.user_id
       WHERE c.approval_status = 'pending' ORDER BY c.submitted_at ASC, c.id ASC LIMIT 6`
    );
    const recentApplications = store.all(
      `SELECT a.id, a.status, a.created_at, u.full_name AS applicant_name, j.title AS job_title, c.company_name
       FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id JOIN users u ON u.id = a.seeker_id
       ORDER BY a.created_at DESC, a.id DESC LIMIT 6`
    );
    const recentUsers = store.all("SELECT id, full_name, email, role, status, created_at FROM users WHERE role != 'admin' ORDER BY created_at DESC, id DESC LIMIT 6");
    res.render('admin/dashboard', { title: 'Admin Dashboard', active: 'overview', stats, pendingCompanies, recentApplications, recentUsers });
  });

  app.get('/admin/users', auth.requireRole('admin'), (req, res) => {
    const q = v.clean(req.query.q, 80);
    const role = ['seeker', 'company', 'admin'].includes(String(req.query.role || '')) ? String(req.query.role) : '';
    const where = ['1 = 1'];
    const params = [];
    if (q) {
      where.push('(u.full_name LIKE ? OR u.email LIKE ?)');
      params.push(`%${q}%`, `%${q}%`);
    }
    if (role) {
      where.push('u.role = ?');
      params.push(role);
    }
    const users = store.all(
      `SELECT u.id, u.full_name, u.email, u.phone, u.role, u.status, u.created_at,
              c.id AS company_id, c.company_name, c.approval_status,
              (SELECT COUNT(*) FROM applications a WHERE a.seeker_id = u.id) AS application_count
       FROM users u LEFT JOIN companies c ON c.user_id = u.id
       WHERE ${where.join(' AND ')} ORDER BY u.created_at DESC, u.id DESC LIMIT 300`,
      params
    );
    res.render('admin/users', { title: 'Manage Users', active: 'users', users, q, role });
  });

  app.post('/admin/users/:id/status', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const target = id ? store.get('SELECT id, role, status FROM users WHERE id = ?', [id]) : null;
    if (!target) return renderError(res, 404, 'User not found', 'This user account does not exist.', 'User not found');
    if (target.role === 'admin' || target.id === req.user.id) {
      auth.setFlash(res, 'error', 'Administrator accounts cannot be suspended here.');
      return res.redirect('/admin/users');
    }
    const next = target.status === 'active' ? 'suspended' : 'active';
    store.run('UPDATE users SET status = ? WHERE id = ?', [next, id]);
    auth.setFlash(res, 'success', next === 'suspended' ? 'User account suspended.' : 'User account reactivated.');
    res.redirect(safeReturn(req.body.return_to, '/admin/users'));
  });

  app.post('/admin/users/:id/delete', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const target = id ? store.get('SELECT id, role FROM users WHERE id = ?', [id]) : null;
    if (!target) return renderError(res, 404, 'User not found', 'This user account does not exist.', 'User not found');
    if (target.role === 'admin' || target.id === req.user.id) {
      auth.setFlash(res, 'error', 'Administrator accounts cannot be deleted.');
      return res.redirect('/admin/users');
    }
    const cvs = store.all(
      `SELECT cv_path FROM applications WHERE seeker_id = ?
       UNION SELECT a.cv_path FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id WHERE c.user_id = ?
       UNION SELECT cv_path FROM seeker_profiles WHERE user_id = ?`,
      [id, id, id]
    );
    store.run('DELETE FROM users WHERE id = ?', [id]);
    cleanupApplicationCvs(cvs);
    auth.setFlash(res, 'success', 'User account and associated records were deleted.');
    res.redirect('/admin/users');
  });

  app.get('/admin/companies', auth.requireRole('admin'), (req, res) => {
    const status = ['draft', 'pending', 'approved', 'rejected'].includes(String(req.query.status || '')) ? String(req.query.status) : '';
    const params = [];
    let where = '1 = 1';
    if (status) {
      where += ' AND c.approval_status = ?';
      params.push(status);
    }
    const companies = store.all(
      `SELECT c.*, u.email AS contact_email, u.status AS user_status,
              (SELECT COUNT(*) FROM jobs j WHERE j.company_id = c.id) AS job_count,
              (SELECT COUNT(*) FROM applications a JOIN jobs j ON j.id = a.job_id WHERE j.company_id = c.id) AS application_count
       FROM companies c JOIN users u ON u.id = c.user_id
       WHERE ${where} ORDER BY CASE c.approval_status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, c.created_at DESC`,
      params
    );
    res.render('admin/companies', { title: 'Manage Companies', active: 'companies', companies, status });
  });

  app.get('/admin/companies/:id', auth.requireRole('admin'), (req, res) => {
    const id = intParam(req.params.id);
    const company = id
      ? store.get('SELECT c.*, u.email AS contact_email, u.phone AS contact_user_phone, u.status AS user_status FROM companies c JOIN users u ON u.id = c.user_id WHERE c.id = ?', [id])
      : null;
    if (!company) return renderError(res, 404, 'Company not found', 'This company profile does not exist.', 'Company not found');
    const jobs = store.all(
      `SELECT j.*, (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id) AS applicant_count
       FROM jobs j WHERE j.company_id = ? ORDER BY j.created_at DESC`,
      [company.id]
    );
    res.render('admin/company', { title: company.company_name || 'Company', active: 'companies', company, jobs, errors: [] });
  });

  app.post('/admin/companies/:id/approve', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const company = id ? store.get('SELECT id, approval_status FROM companies WHERE id = ?', [id]) : null;
    if (!company) return renderError(res, 404, 'Company not found', 'This company profile does not exist.', 'Company not found');
    if (company.approval_status === 'draft') {
      auth.setFlash(res, 'error', 'The company has not submitted its profile for approval yet.');
      return res.redirect(`/admin/companies/${id}`);
    }
    const now = nowSql();
    store.run("UPDATE companies SET approval_status = 'approved', review_note = NULL, reviewed_at = ?, updated_at = ? WHERE id = ?", [now, now, id]);
    auth.setFlash(res, 'success', 'Company approved. The employer can now post vacancies.');
    res.redirect(safeReturn(req.body.return_to, `/admin/companies/${id}`));
  });

  app.post('/admin/companies/:id/reject', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const company = id ? store.get('SELECT id, approval_status FROM companies WHERE id = ?', [id]) : null;
    if (!company) return renderError(res, 404, 'Company not found', 'This company profile does not exist.', 'Company not found');
    const note = v.clean(req.body.review_note, 500);
    if (note.length < 5) {
      auth.setFlash(res, 'error', 'Add a short review note explaining why the company profile needs changes.');
      return res.redirect(`/admin/companies/${id}`);
    }
    const now = nowSql();
    store.run("UPDATE companies SET approval_status = 'rejected', review_note = ?, reviewed_at = ?, updated_at = ? WHERE id = ?", [note, now, now, id]);
    auth.setFlash(res, 'success', 'Company profile returned for changes with a review note.');
    res.redirect(`/admin/companies/${id}`);
  });

  app.get('/admin/jobs', auth.requireRole('admin'), (req, res) => {
    const status = ['open', 'closed'].includes(String(req.query.status || '')) ? String(req.query.status) : '';
    const params = [];
    let where = '1 = 1';
    if (status) {
      where += ' AND j.status = ?';
      params.push(status);
    }
    const jobs = store.all(
      `SELECT j.*, c.company_name, c.approval_status,
              (SELECT COUNT(*) FROM applications a WHERE a.job_id = j.id) AS applicant_count
       FROM jobs j JOIN companies c ON c.id = j.company_id
       WHERE ${where} ORDER BY j.created_at DESC, j.id DESC LIMIT 300`,
      params
    );
    res.render('admin/jobs', { title: 'Manage Jobs', active: 'jobs', jobs, status });
  });

  app.get('/admin/jobs/new', auth.requireRole('admin'), (req, res) => {
    const companies = store.all('SELECT id, company_name, approval_status FROM companies ORDER BY company_name COLLATE NOCASE');
    res.render('admin/job-form', {
      title: 'Add a Job',
      active: 'jobs',
      form: { employment_type: 'Full-time', vacancies: 1, status: 'open' },
      errors: [],
      companies,
      actionUrl: '/admin/jobs',
    });
  });

  app.post('/admin/jobs', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const companies = store.all('SELECT id, company_name, approval_status FROM companies ORDER BY company_name COLLATE NOCASE');
    const { values, data, errors } = validateJobInput(req.body);
    const company = data.company_id ? store.get('SELECT id, approval_status FROM companies WHERE id = ?', [data.company_id]) : null;
    if (!company) errors.push('Select a valid company for this job.');
    if (errors.length) {
      return res.status(400).render('admin/job-form', { title: 'Add a Job', active: 'jobs', form: values, errors, companies, actionUrl: '/admin/jobs' });
    }
    const now = nowSql();
    const result = store.run(
      `INSERT INTO jobs (company_id, title, category, description, requirements, salary_min, salary_max, duty_hours, location, accommodation, food, iqama_requirement, vacancies, employment_type, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [company.id, data.title, data.category, data.description, data.requirements, data.salary_min, data.salary_max, data.duty_hours, data.location, data.accommodation, data.food, data.iqama_requirement, data.vacancies, data.employment_type, data.status, now, now]
    );
    auth.setFlash(res, 'success', company.approval_status === 'approved' ? 'Job added and visible on the public job board.' : 'Job added. It will become public once the company is approved.');
    res.redirect(`/admin/jobs/${result.id}/edit`);
  });

  app.get('/admin/jobs/:id/edit', auth.requireRole('admin'), (req, res) => {
    const id = intParam(req.params.id);
    const job = id ? store.get('SELECT * FROM jobs WHERE id = ?', [id]) : null;
    if (!job) return renderError(res, 404, 'Job not found', 'This job does not exist.', 'Job not found');
    const companies = store.all('SELECT id, company_name, approval_status FROM companies ORDER BY company_name COLLATE NOCASE');
    res.render('admin/job-form', { title: 'Edit Job', active: 'jobs', form: { ...job, company_id: job.company_id }, errors: [], companies, actionUrl: `/admin/jobs/${job.id}` });
  });

  app.post('/admin/jobs/:id', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const job = id ? store.get('SELECT * FROM jobs WHERE id = ?', [id]) : null;
    if (!job) return renderError(res, 404, 'Job not found', 'This job does not exist.', 'Job not found');
    const companies = store.all('SELECT id, company_name, approval_status FROM companies ORDER BY company_name COLLATE NOCASE');
    const { values, data, errors } = validateJobInput(req.body);
    const company = data.company_id ? store.get('SELECT id, approval_status FROM companies WHERE id = ?', [data.company_id]) : null;
    if (!company) errors.push('Select a valid company for this job.');
    if (errors.length) {
      return res.status(400).render('admin/job-form', { title: 'Edit Job', active: 'jobs', form: { ...values, id: job.id }, errors, companies, actionUrl: `/admin/jobs/${job.id}` });
    }
    store.run(
      `UPDATE jobs SET company_id = ?, title = ?, category = ?, description = ?, requirements = ?, salary_min = ?, salary_max = ?,
       duty_hours = ?, location = ?, accommodation = ?, food = ?, iqama_requirement = ?, vacancies = ?, employment_type = ?,
       status = ?, updated_at = ? WHERE id = ?`,
      [company.id, data.title, data.category, data.description, data.requirements, data.salary_min, data.salary_max, data.duty_hours, data.location, data.accommodation, data.food, data.iqama_requirement, data.vacancies, data.employment_type, data.status, nowSql(), job.id]
    );
    auth.setFlash(res, 'success', 'Job updated.');
    res.redirect('/admin/jobs');
  });

  app.post('/admin/jobs/:id/status', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const job = id ? store.get('SELECT id, status FROM jobs WHERE id = ?', [id]) : null;
    if (!job) return renderError(res, 404, 'Job not found', 'This job does not exist.', 'Job not found');
    const next = job.status === 'open' ? 'closed' : 'open';
    store.run('UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?', [next, nowSql(), id]);
    auth.setFlash(res, 'success', next === 'open' ? 'Job reopened.' : 'Job closed.');
    res.redirect(safeReturn(req.body.return_to, '/admin/jobs'));
  });

  app.post('/admin/jobs/:id/delete', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const job = id ? store.get('SELECT id FROM jobs WHERE id = ?', [id]) : null;
    if (!job) return renderError(res, 404, 'Job not found', 'This job does not exist.', 'Job not found');
    const apps = store.all('SELECT cv_path FROM applications WHERE job_id = ?', [id]);
    store.run('DELETE FROM jobs WHERE id = ?', [id]);
    cleanupApplicationCvs(apps);
    auth.setFlash(res, 'success', 'Job and its applications were deleted.');
    res.redirect('/admin/jobs');
  });

  app.get('/admin/applications', auth.requireRole('admin'), (req, res) => {
    const statusFilter = v.APP_STATUSES.some((s) => s.value === req.query.status) ? req.query.status : '';
    const params = [];
    let where = '1 = 1';
    if (statusFilter) {
      where += ' AND a.status = ?';
      params.push(statusFilter);
    }
    const applications = store.all(
      `SELECT a.id, a.status, a.created_at, a.updated_at, j.title AS job_title, c.company_name, c.id AS company_id,
              u.full_name AS applicant_name, u.email AS applicant_email
       FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id JOIN users u ON u.id = a.seeker_id
       WHERE ${where} ORDER BY a.created_at DESC, a.id DESC LIMIT 500`,
      params
    );
    res.render('admin/applications', { title: 'All Applications', active: 'applications', applications, statusFilter });
  });

  app.get('/admin/applications/:id', auth.requireRole('admin'), (req, res) => {
    const id = intParam(req.params.id);
    const detail = id ? fetchApplicationDetail(id) : null;
    if (!detail) return renderError(res, 404, 'Application not found', 'This application does not exist.', 'Application not found');
    res.render('admin/application', {
      title: 'Application Review',
      active: 'applications',
      ...detail,
      actionUrl: `/admin/applications/${id}/status`,
      backUrl: '/admin/applications',
      hasCv: Boolean(store.cvPath(detail.application.cv_path)),
    });
  });

  app.post('/admin/applications/:id/status', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const appRow = id ? store.get('SELECT id, status FROM applications WHERE id = ?', [id]) : null;
    if (!appRow) return renderError(res, 404, 'Application not found', 'This application does not exist.', 'Application not found');
    const status = String(req.body.status || '');
    if (!v.APP_STATUSES.some((s) => s.value === status)) {
      auth.setFlash(res, 'error', 'Select a valid application status.');
      return res.redirect(`/admin/applications/${id}`);
    }
    const note = v.clean(req.body.company_note, 1000);
    const now = nowSql();
    store.run('UPDATE applications SET status = ?, company_note = ?, status_updated_at = ?, updated_at = ? WHERE id = ?', [status, note, now, now, id]);
    if (status !== appRow.status) {
      store.run('INSERT INTO status_history (application_id, status, note, changed_by, created_at) VALUES (?, ?, ?, ?, ?)', [id, status, note || null, req.user.id, now]);
    }
    auth.setFlash(res, 'success', `Application status updated to “${APP_STATUS_LABELS[status]}”.`);
    res.redirect(`/admin/applications/${id}`);
  });

  app.post('/admin/applications/:id/delete', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const appRow = id ? store.get('SELECT id, cv_path FROM applications WHERE id = ?', [id]) : null;
    if (!appRow) return renderError(res, 404, 'Application not found', 'This application does not exist.', 'Application not found');
    store.run('DELETE FROM applications WHERE id = ?', [id]);
    store.deleteCv(appRow.cv_path);
    auth.setFlash(res, 'success', 'Application and stored CV deleted.');
    res.redirect('/admin/applications');
  });

  app.get('/admin/messages', auth.requireRole('admin'), (req, res) => {
    const messages = store.all('SELECT * FROM contact_messages ORDER BY CASE status WHEN \'new\' THEN 0 ELSE 1 END, created_at DESC, id DESC LIMIT 300');
    res.render('admin/messages', { title: 'Contact Inbox', active: 'messages', messages, errors: [] });
  });

  app.post('/admin/messages/:id/read', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const message = id ? store.get('SELECT id, status FROM contact_messages WHERE id = ?', [id]) : null;
    if (!message) return renderError(res, 404, 'Message not found', 'This contact message does not exist.', 'Message not found');
    store.run('UPDATE contact_messages SET status = ? WHERE id = ?', [message.status === 'new' ? 'read' : 'new', id]);
    res.redirect('/admin/messages');
  });

  app.post('/admin/messages/:id/delete', auth.requireRole('admin'), auth.csrfProtection, (req, res) => {
    const id = intParam(req.params.id);
    const message = id ? store.get('SELECT id FROM contact_messages WHERE id = ?', [id]) : null;
    if (!message) return renderError(res, 404, 'Message not found', 'This contact message does not exist.', 'Message not found');
    store.run('DELETE FROM contact_messages WHERE id = ?', [id]);
    auth.setFlash(res, 'success', 'Contact message deleted.');
    res.redirect('/admin/messages');
  });

  // ---------------------------------------------------------------- account
  app.get('/account/password', auth.requireRole('seeker', 'company', 'admin'), (req, res) => {
    res.render('account/password', { title: 'Change Password', errors: [], active: 'account' });
  });

  app.post('/account/password', auth.requireRole('seeker', 'company', 'admin'), auth.csrfProtection, async (req, res) => {
    const current = typeof req.body.current_password === 'string' ? req.body.current_password : '';
    const next = typeof req.body.new_password === 'string' ? req.body.new_password : '';
    const confirm = typeof req.body.confirm_password === 'string' ? req.body.confirm_password : '';
    const errors = [];
    const user = store.get('SELECT id, password_hash FROM users WHERE id = ?', [req.user.id]);
    const ok = await bcrypt.compare(current, user ? user.password_hash : DUMMY_HASH);
    if (!ok) errors.push('Your current password is incorrect.');
    const pwError = v.validatePassword(next);
    if (pwError) errors.push(pwError);
    if (next !== confirm) errors.push('The new passwords do not match.');
    if (ok && current === next) errors.push('Your new password must be different from your current password.');
    if (errors.length) {
      return res.status(400).render('account/password', { title: 'Change Password', errors, active: 'account' });
    }
    const hash = await bcrypt.hash(next, 12);
    store.run('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.user.id]);
    auth.setFlash(res, 'success', 'Your password has been changed.');
    res.redirect(dashboardFor(req.user.role));
  });

  // ---------------------------------------------------------------- errors
  app.use((req, res) => {
    if (res.headersSent) return;
    res.status(404).render('error', {
      title: 'Page not found',
      code: 404,
      heading: 'Page not found',
      message: 'The page you requested does not exist or may have moved. Use the navigation above to continue.',
    });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    console.error('Request failed:', err && err.message ? err.message : err);
    let status = 500;
    let message = 'Something went wrong on our side. Please try again in a moment.';
    if (err && err.type === 'entity.too.large') {
      status = 413;
      message = 'The submitted form is too large.';
    }
    res.status(status).render('error', {
      title: 'Server error',
      code: status,
      heading: status === 413 ? 'Request too large' : 'Something went wrong',
      message,
    });
  });

  return { app, store, auth };
}

module.exports = { createPortal, formatDate, formatDateTime, formatSAR, salaryRange, validateJobInput, validateCompanyInput, profileCompletion };

if (require.main === module) {
  (async () => {
    const dataDir = process.env.DATA_DIR || path.join(ROOT, 'data');
    const portal = await createPortal({
      dataDir,
      adminEmail: process.env.ADMIN_EMAIL,
      adminPassword: process.env.ADMIN_PASSWORD,
    });
    if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
      const admin = portal.store.get("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
      if (!admin) console.warn('No admin account exists yet. Set ADMIN_EMAIL and ADMIN_PASSWORD in the environment to create the first administrator at startup.');
    }
    const port = Number(process.env.PORT) || 3000;
    portal.app.listen(port, '0.0.0.0', () => {
      console.log(`AROZ WORKLINK listening on http://0.0.0.0:${port}`);
    });
  })().catch((err) => {
    console.error('Failed to start AROZ WORKLINK:', err);
    process.exit(1);
  });
}
