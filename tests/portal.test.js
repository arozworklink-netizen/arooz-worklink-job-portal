'use strict';

// End-to-end integration tests for AROZ WORKLINK.
// Boots the real Express app on an ephemeral port against a temporary data
// directory and walks the full recruitment workflow with real HTTP requests.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createPortal } = require('../src/server');

const ADMIN_EMAIL = 'admin@aroz.test';
const ADMIN_PASSWORD = 'AdminPass123';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n', 'latin1');

let portal;
let server;
let base;
let dataDir;

class Client {
  constructor() {
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  capture(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const raw of list) {
      const pair = raw.split(';')[0];
      const idx = pair.indexOf('=');
      if (idx > 0) this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
  }

  async request(method, urlPath, { form, multipart, headers = {} } = {}) {
    const finalHeaders = { cookie: this.cookieHeader(), ...headers };
    let body;
    if (form) {
      finalHeaders['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    } else if (multipart) {
      body = multipart();
    }
    const res = await fetch(base + urlPath, { method, headers: finalHeaders, body, redirect: 'manual' });
    this.capture(res);
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text, headers: res.headers };
  }

  async get(urlPath) {
    return this.request('GET', urlPath);
  }

  csrf() {
    return this.cookies.get('aroz_csrf') || '';
  }

  async post(urlPath, fields = {}) {
    return this.request('POST', urlPath, { form: { ...fields, _csrf: this.csrf() } });
  }
}

const register = (client, role, extra) =>
  client.post('/register', {
    role,
    password: 'SecretPass123',
    confirm_password: 'SecretPass123',
    ...extra,
  });

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aroz-test-'));
  portal = await createPortal({ dataDir, adminEmail: ADMIN_EMAIL, adminPassword: ADMIN_PASSWORD });
  server = portal.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (portal && portal.store) portal.store.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('public pages render with AROZ WORKLINK branding', async () => {
  const guest = new Client();
  const health = await guest.get('/healthz');
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.text).ok, true);

  for (const route of ['/', '/about', '/jobs', '/contact', '/login', '/register']) {
    const res = await guest.get(route);
    assert.equal(res.status, 200, `${route} should render`);
    assert.match(res.text, /AROZ WORKLINK/i, `${route} should carry the brand`);
  }
});

test('protected routes redirect guests and reject missing CSRF', async () => {
  const guest = new Client();
  const admin = await guest.get('/admin');
  assert.equal(admin.status, 302);
  assert.match(admin.location, /\/login/);

  await guest.get('/contact');
  const noCsrf = await guest.request('POST', '/contact', {
    form: { name: 'Test', email: 'test@example.com', subject: 'Hi', message: 'Hello there' },
  });
  assert.equal(noCsrf.status, 403);
});

test('admin logs in with bootstrapped credentials', async () => {
  const admin = new Client();
  await admin.get('/login');
  const bad = await admin.post('/login', { email: ADMIN_EMAIL, password: 'WrongPass123' });
  assert.equal(bad.status, 401);

  const ok = await admin.post('/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  assert.equal(ok.status, 302);
  assert.match(ok.location, /^\/admin/);

  const dash = await admin.get('/admin');
  assert.equal(dash.status, 200);
  assert.match(dash.text, /Admin/i);
});

test('company registration, approval workflow, and job posting', async () => {
  const admin = new Client();
  await admin.get('/login');
  await admin.post('/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });

  const company = new Client();
  await company.get('/register');
  const reg = await register(company, 'company', {
    company_name: 'Al Noor Contracting',
    full_name: 'Hiring Manager',
    email: 'hr@alnoor.test',
    phone: '0501234567',
  });
  assert.equal(reg.status, 302);
  assert.match(reg.location, /^\/company/);

  // Submit profile for approval
  const profile = await company.post('/company/profile', {
    company_name: 'Al Noor Contracting',
    industry: 'Construction',
    company_size: '11-50',
    website: 'https://alnoor.test',
    city: 'Riyadh',
    address: 'King Fahd Road',
    description: 'We are a leading Saudi contracting company building major infrastructure projects.',
    contact_name: 'Hiring Manager',
    contact_phone: '0501234567',
    action: 'submit',
  });
  assert.equal(profile.status, 302);

  const pending = portal.store.get("SELECT id, approval_status FROM companies WHERE company_name = ?", ['Al Noor Contracting']);
  assert.equal(pending.approval_status, 'pending');

  // Cannot post a job before approval
  await company.get('/company/jobs/new');
  const blocked = await company.post('/company/jobs', {
    title: 'Site Engineer',
    category: 'Construction & Engineering',
    employment_type: 'Full-time',
    vacancies: '3',
    salary_min: '6000',
    salary_max: '9000',
    duty_hours: '8 hours per day',
    location: 'Riyadh, Saudi Arabia',
    accommodation: 'Shared company housing provided',
    food: 'Two meals per day provided',
    iqama_requirement: 'Valid transferable Iqama required',
    description: 'We need an experienced site engineer to supervise construction teams on major projects.',
    requirements: 'Bachelor degree in civil engineering, 3 years experience.',
    status: 'open',
  });
  assert.equal(blocked.status, 302);
  assert.equal(portal.store.all("SELECT id FROM jobs WHERE title = 'Site Engineer'").length, 0);

  // Admin approves the company
  const list = await admin.get('/admin/companies');
  assert.equal(list.status, 200);
  assert.match(list.text, /Al Noor Contracting/);

  const approve = await admin.post(`/admin/companies/${pending.id}/approve`, { review_note: 'Documents verified' });
  assert.equal(approve.status, 302);
  assert.equal(portal.store.get('SELECT approval_status FROM companies WHERE id = ?', [pending.id]).approval_status, 'approved');

  // Now the company can publish a vacancy
  await company.get('/company/jobs/new');
  const posted = await company.post('/company/jobs', {
    title: 'Site Engineer',
    category: 'Construction & Engineering',
    employment_type: 'Full-time',
    vacancies: '3',
    salary_min: '6000',
    salary_max: '9000',
    duty_hours: '8 hours per day',
    location: 'Riyadh, Saudi Arabia',
    accommodation: 'Shared company housing provided',
    food: 'Two meals per day provided',
    iqama_requirement: 'Valid transferable Iqama required',
    description: 'We need an experienced site engineer to supervise construction teams on major projects.',
    requirements: 'Bachelor degree in civil engineering, 3 years experience.',
    status: 'open',
  });
  assert.equal(posted.status, 302);
  const job = portal.store.get("SELECT * FROM jobs WHERE title = 'Site Engineer'");
  assert.ok(job, 'job should be created');
  assert.equal(job.status, 'open');
  assert.match(posted.location, new RegExp(`/jobs/${job.id}`));
});

test('public jobs listing and details show every Saudi requirement', async () => {
  const guest = new Client();
  const list = await guest.get('/jobs');
  assert.equal(list.status, 200);
  assert.match(list.text, /Site Engineer/);
  assert.match(list.text, /Al Noor Contracting/);

  const search = await guest.get('/jobs?q=Engineer');
  assert.equal(search.status, 200);
  assert.match(search.text, /Site Engineer/);

  const job = portal.store.get("SELECT id FROM jobs WHERE title = 'Site Engineer'");
  const detail = await guest.get(`/jobs/${job.id}`);
  assert.equal(detail.status, 200);
  assert.match(detail.text, /Site Engineer/);
  assert.match(detail.text, /SAR/);
  assert.match(detail.text, /8 hours per day/);
  assert.match(detail.text, /Riyadh/);
  assert.match(detail.text, /Shared company housing provided/);
  assert.match(detail.text, /Two meals per day provided/);
  assert.match(detail.text, /Valid transferable Iqama required/);
});

test('seeker profile, PDF CV upload, application and private CV protection', async () => {
  const seeker = new Client();
  await seeker.get('/register');
  const reg = await register(seeker, 'seeker', {
    full_name: 'Omar Abdullah',
    email: 'omar@seeker.test',
    phone: '0559876543',
  });
  assert.equal(reg.status, 302);
  assert.match(reg.location, /^\/seeker/);

  await seeker.get('/seeker/profile');
  const saved = await seeker.post('/seeker/profile', {
    full_name: 'Omar Abdullah',
    phone: '0559876543',
    nationality: 'Saudi',
    city: 'Riyadh',
    category: 'Construction & Engineering',
    experience_years: '4',
    bio: 'Civil engineer with four years of site supervision experience in Riyadh.',
    skills: 'AutoCAD, Site supervision, QA/QC',
  });
  assert.equal(saved.status, 302);

  // Reject non-PDF upload
  await seeker.get('/seeker/profile');
  const fake = await seeker.request('POST', '/seeker/cv', {
    multipart: () => {
      const fd = new FormData();
      fd.append('_csrf', seeker.csrf());
      fd.append('cv', new Blob([Buffer.from('not a pdf')], { type: 'application/pdf' }), 'fake.pdf');
      return fd;
    },
  });
  assert.equal(fake.status, 302);
  const beforeCv = portal.store.get("SELECT user_id FROM users WHERE email = 'omar@seeker.test'");
  assert.equal(portal.store.get('SELECT cv_path FROM seeker_profiles WHERE user_id = ?', [beforeCv.id]).cv_path, null);

  // Real PDF upload
  const upload = await seeker.request('POST', '/seeker/cv', {
    multipart: () => {
      const fd = new FormData();
      fd.append('_csrf', seeker.csrf());
      fd.append('cv', new Blob([PDF], { type: 'application/pdf' }), 'Omar-CV.pdf');
      return fd;
    },
  });
  assert.equal(upload.status, 302);
  const profileRow = portal.store.get('SELECT cv_path FROM seeker_profiles WHERE user_id = ?', [beforeCv.id]);
  assert.ok(profileRow.cv_path, 'CV should be stored');

  const job = portal.store.get("SELECT id FROM jobs WHERE title = 'Site Engineer'");
  await seeker.get(`/jobs/${job.id}`);
  const apply = await seeker.post(`/jobs/${job.id}/apply`, {
    cover_letter: 'I am very interested in this site engineer vacancy and meet all requirements.',
  });
  assert.equal(apply.status, 302);
  assert.match(apply.location, /\/seeker\/applications\/\d+/);

  const application = portal.store.get('SELECT * FROM applications WHERE job_id = ? AND seeker_id = ?', [job.id, beforeCv.id]);
  assert.ok(application, 'application should exist');

  // Duplicate apply is rejected without creating a second row
  const again = await seeker.post(`/jobs/${job.id}/apply`, { cover_letter: 'Applying again with the same details here.' });
  assert.equal(again.status, 302);
  assert.equal(portal.store.all('SELECT id FROM applications WHERE job_id = ? AND seeker_id = ?', [job.id, beforeCv.id]).length, 1);

  // Track status & history
  const history = await seeker.get('/seeker/applications');
  assert.equal(history.status, 200);
  assert.match(history.text, /Site Engineer/);

  const detail = await seeker.get(`/seeker/applications/${application.id}`);
  assert.equal(detail.status, 200);
  assert.match(detail.text, /Submitted/);

  // CV privacy: guest denied, another company denied, owner/company/admin allowed
  const guest = new Client();
  const guestCv = await guest.get(`/secure/cv/${application.id}`);
  assert.equal(guestCv.status, 403);

  const otherCompany = new Client();
  await otherCompany.get('/register');
  await register(otherCompany, 'company', {
    company_name: 'Other Corp',
    full_name: 'Other HR',
    email: 'hr@other.test',
    phone: '0509998888',
  });
  const otherCv = await otherCompany.get(`/secure/cv/${application.id}`);
  assert.equal(otherCv.status, 403);

  const ownCv = await seeker.get(`/secure/profile-cv`);
  assert.equal(ownCv.status, 200);
  assert.match(ownCv.headers.get('content-type') || '', /application\/pdf/);

  // Public pages never expose the CV path
  const publicJob = await guest.get(`/jobs/${job.id}`);
  assert.doesNotMatch(publicJob.text, /uploads\/cvs|\.pdf"/);

  // Role isolation
  assert.equal((await seeker.get('/admin')).status, 403);
  assert.equal((await seeker.get('/company')).status, 403);
  assert.equal((await otherCompany.get('/seeker')).status, 403);
});

test('company reviews applicant, updates status, and seeker sees it', async () => {
  const company = new Client();
  await company.get('/login');
  const login = await company.post('/login', { email: 'hr@alnoor.test', password: 'SecretPass123' });
  assert.equal(login.status, 302);

  const application = portal.store.get(
    `SELECT a.id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE j.title = 'Site Engineer'`
  );
  const applicants = await company.get('/company/applicants');
  assert.equal(applicants.status, 200);
  assert.match(applicants.text, /Omar Abdullah/);

  const detail = await company.get(`/company/applications/${application.id}`);
  assert.equal(detail.status, 200);
  assert.match(detail.text, /Omar Abdullah/);

  const cv = await company.get(`/secure/cv/${application.id}`);
  assert.equal(cv.status, 200);
  assert.match(cv.text, /%PDF-1\.4/);

  const update = await company.post(`/company/applications/${application.id}/status`, {
    status: 'shortlisted',
    company_note: 'Strong CV, inviting for interview.',
  });
  assert.equal(update.status, 302);
  assert.equal(portal.store.get('SELECT status FROM applications WHERE id = ?', [application.id]).status, 'shortlisted');

  // Company cannot touch an application for another company's job
  const otherCompanyLogin = new Client();
  await otherCompanyLogin.get('/login');
  await otherCompanyLogin.post('/login', { email: 'hr@other.test', password: 'SecretPass123' });
  const forbidden = await otherCompanyLogin.get(`/company/applications/${application.id}`);
  assert.equal(forbidden.status, 404);

  const seeker = new Client();
  await seeker.get('/login');
  await seeker.post('/login', { email: 'omar@seeker.test', password: 'SecretPass123' });
  const tracked = await seeker.get(`/seeker/applications/${application.id}`);
  assert.equal(tracked.status, 200);
  assert.match(tracked.text, /Shortlisted/);
  assert.match(tracked.text, /Strong CV, inviting for interview/);
});

test('admin manages applications, jobs, users, companies and messages', async () => {
  const admin = new Client();
  await admin.get('/login');
  await admin.post('/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });

  const application = portal.store.get('SELECT id FROM applications LIMIT 1');
  const apps = await admin.get('/admin/applications');
  assert.equal(apps.status, 200);
  assert.match(apps.text, /Site Engineer/);
  assert.match(apps.text, /Omar Abdullah/);

  const adminCv = await admin.get(`/secure/cv/${application.id}`);
  assert.equal(adminCv.status, 200);
  assert.match(adminCv.text, /%PDF-1\.4/);

  const setStatus = await admin.post(`/admin/applications/${application.id}/status`, {
    status: 'interview',
    company_note: 'Scheduled for next week.',
  });
  assert.equal(setStatus.status, 302);
  assert.equal(portal.store.get('SELECT status FROM applications WHERE id = ?', [application.id]).status, 'interview');

  // Contact message flows into the admin inbox
  const guest = new Client();
  await guest.get('/contact');
  const msg = await guest.post('/contact', {
    name: 'Visitor',
    email: 'visitor@example.com',
    phone: '0501112222',
    subject: 'Question about vacancies',
    message: 'Assalamu alaikum, how do I register as a job seeker on AROZ WORKLINK?',
  });
  assert.equal(msg.status, 302);
  const messages = await admin.get('/admin/messages');
  assert.equal(messages.status, 200);
  assert.match(messages.text, /Question about vacancies/);

  // Suspend and reactivate a user
  const other = portal.store.get("SELECT id FROM users WHERE email = 'hr@other.test'");
  const suspend = await admin.post(`/admin/users/${other.id}/status`, {});
  assert.equal(suspend.status, 302);
  assert.equal(portal.store.get('SELECT status FROM users WHERE id = ?', [other.id]).status, 'suspended');
  await admin.post(`/admin/users/${other.id}/status`, {});
  assert.equal(portal.store.get('SELECT status FROM users WHERE id = ?', [other.id]).status, 'active');

  // Admin can add a job under an approved company and delete it
  await admin.get('/admin/jobs/new');
  const created = await admin.post('/admin/jobs', {
    company_id: portal.store.get("SELECT id FROM companies WHERE company_name = 'Al Noor Contracting'").id,
    title: 'Admin Posted Role',
    category: 'Information Technology',
    employment_type: 'Full-time',
    vacancies: '1',
    salary_min: '8000',
    salary_max: '10000',
    duty_hours: '8 hours per day',
    location: 'Jeddah, Saudi Arabia',
    accommodation: 'Housing allowance included',
    food: 'Food allowance included',
    iqama_requirement: 'Valid Iqama required',
    description: 'An administrator-created vacancy used to verify the complete job management workflow.',
    requirements: 'Two years of relevant experience.',
    status: 'open',
  });
  assert.equal(created.status, 302);
  const adminJob = portal.store.get("SELECT id FROM jobs WHERE title = 'Admin Posted Role'");
  assert.ok(adminJob, 'admin-created job should exist');

  const del = await admin.post(`/admin/jobs/${adminJob.id}/delete`, {});
  assert.equal(del.status, 302);
  assert.equal(portal.store.get('SELECT id FROM jobs WHERE id = ?', [adminJob.id]), null);
});
