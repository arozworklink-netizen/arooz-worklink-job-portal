'use strict';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[0-9+()\-\s]{7,25}$/;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;

function clean(value, max = 500) {
  return String(value ?? '')
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, max);
}

function isEmail(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value.trim());
}

function normalizeEmail(value) {
  return clean(value, 254).toLowerCase();
}

function validatePassword(password) {
  if (typeof password !== 'string') return 'Password is required.';
  if (password.length < 8) return 'Password must be at least 8 characters long.';
  if (password.length > 128) return 'Password is too long.';
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include at least one letter and one number.';
  }
  return null;
}

function isPhone(value) {
  return value === '' || PHONE_RE.test(value);
}

function isHttpUrl(value) {
  return value === '' || (value.length <= 300 && URL_RE.test(value));
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function nonNegativeInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function isPdfBuffer(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 200 &&
    buffer.subarray(0, 5).toString('latin1') === '%PDF-'
  );
}

const JOB_CATEGORIES = [
  'Construction & Engineering',
  'Logistics & Transport',
  'Healthcare & Medical',
  'Hospitality & Tourism',
  'Retail & Sales',
  'Manufacturing & Industrial',
  'Administration & Office',
  'Information Technology',
  'Education & Training',
  'Facilities & Maintenance',
  'Finance & Accounting',
  'Other',
];

const APP_STATUSES = [
  { value: 'submitted', label: 'Submitted' },
  { value: 'under_review', label: 'Under review' },
  { value: 'shortlisted', label: 'Shortlisted' },
  { value: 'interview', label: 'Interview' },
  { value: 'hired', label: 'Hired' },
  { value: 'rejected', label: 'Not selected' },
];

module.exports = {
  clean,
  isEmail,
  normalizeEmail,
  validatePassword,
  isPhone,
  isHttpUrl,
  positiveInt,
  nonNegativeInt,
  isPdfBuffer,
  JOB_CATEGORIES,
  APP_STATUSES,
};
