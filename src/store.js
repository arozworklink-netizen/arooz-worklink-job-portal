'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('seeker','company','admin')),
  full_name TEXT NOT NULL,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS seeker_profiles (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  nationality TEXT,
  current_location TEXT,
  city TEXT,
  category TEXT,
  experience_years INTEGER NOT NULL DEFAULT 0,
  bio TEXT,
  skills TEXT,
  cv_path TEXT,
  cv_name TEXT,
  cv_size INTEGER,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL DEFAULT '',
  industry TEXT,
  company_size TEXT,
  website TEXT,
  city TEXT,
  address TEXT,
  description TEXT,
  contact_name TEXT,
  contact_phone TEXT,
  approval_status TEXT NOT NULL DEFAULT 'draft' CHECK (approval_status IN ('draft','pending','approved','rejected')),
  review_note TEXT,
  submitted_at TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  requirements TEXT,
  salary_min INTEGER NOT NULL CHECK (salary_min > 0),
  salary_max INTEGER NOT NULL CHECK (salary_max >= salary_min),
  duty_hours TEXT NOT NULL,
  location TEXT NOT NULL,
  accommodation TEXT NOT NULL,
  food TEXT NOT NULL,
  iqama_requirement TEXT NOT NULL,
  vacancies INTEGER NOT NULL DEFAULT 1,
  employment_type TEXT NOT NULL DEFAULT 'Full-time',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  seeker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cover_letter TEXT,
  cv_path TEXT NOT NULL,
  cv_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','under_review','shortlisted','interview','hired','rejected')),
  company_note TEXT,
  status_updated_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  UNIQUE (job_id, seeker_id)
);

CREATE TABLE IF NOT EXISTS contact_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','read')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  note TEXT,
  changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company_id);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_applications_job ON applications(job_id);
CREATE INDEX IF NOT EXISTS idx_applications_seeker ON applications(seeker_id);
CREATE INDEX IF NOT EXISTS idx_history_application ON status_history(application_id);
`;

function sanitizeOriginalName(name) {
  const base = path.basename(String(name || 'cv.pdf')).replace(/[\u0000-\u001f\u007f]/g, ' ');
  const cleaned = base.replace(/[^a-zA-Z0-9._ -]/g, '_').trim().slice(0, 120);
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned || 'cv'}.pdf`;
}

function normalizeParams(params) {
  return (params || []).map((value) => (value === undefined ? null : value));
}

class Store {
  constructor({ dataDir }) {
    this.dataDir = path.resolve(dataDir);
    this.dbFile = path.join(this.dataDir, 'aroz.sqlite');
    this.cvDir = path.join(this.dataDir, 'uploads', 'cvs');
    this.db = null;
  }

  async init() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o750 });
    fs.mkdirSync(this.cvDir, { recursive: true, mode: 0o750 });
    const SQL = await initSqlJs();
    if (fs.existsSync(this.dbFile)) {
      this.db = new SQL.Database(fs.readFileSync(this.dbFile));
    } else {
      this.db = new SQL.Database();
    }
    this.db.run('PRAGMA foreign_keys = ON');
    this.db.exec(SCHEMA);
    this.persist();
    return this;
  }

  persist() {
    const data = Buffer.from(this.db.export());
    const tmp = `${this.dbFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o640 });
    fs.renameSync(tmp, this.dbFile);
  }

  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(normalizeParams(params));
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  get(sql, params = []) {
    const rows = this.all(sql, params);
    return rows.length ? rows[0] : null;
  }

  run(sql, params = []) {
    this.db.run(sql, normalizeParams(params));
    const changes = this.db.getRowsModified();
    const row = this.get('SELECT last_insert_rowid() AS id');
    this.persist();
    return { id: row ? Number(row.id) : 0, changes };
  }

  saveCv(buffer, originalName) {
    const storedName = `${crypto.randomUUID()}.pdf`;
    const dest = path.join(this.cvDir, storedName);
    fs.writeFileSync(dest, buffer, { mode: 0o640 });
    return {
      storedName,
      originalName: sanitizeOriginalName(originalName),
      size: buffer.length,
    };
  }

  copyCv(storedName) {
    if (!storedName || path.basename(storedName) !== storedName) return null;
    const source = path.join(this.cvDir, storedName);
    if (!fs.existsSync(source)) return null;
    const newName = `${crypto.randomUUID()}.pdf`;
    fs.copyFileSync(source, path.join(this.cvDir, newName));
    return newName;
  }

  cvPath(storedName) {
    if (!storedName || path.basename(storedName) !== storedName) return null;
    const full = path.join(this.cvDir, storedName);
    if (!full.startsWith(this.cvDir + path.sep) || !fs.existsSync(full)) return null;
    return full;
  }

  deleteCv(storedName) {
    const full = this.cvPath(storedName);
    if (full) {
      try {
        fs.unlinkSync(full);
      } catch (_) {
        /* file already removed */
      }
    }
  }
}

module.exports = { Store, SCHEMA, sanitizeOriginalName };
