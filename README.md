# AROZ WORKLINK — Saudi Arabia Recruitment & Employment Portal

A complete, self-hosted recruitment portal for the Kingdom of Saudi Arabia built with free and open-source technologies: **Node.js, Express, EJS, SQLite (via sql.js) and vanilla CSS/JS**. No paid APIs or external services are required.

## Roles & Features

| Role | Capabilities |
| --- | --- |
| **Job Seeker** | Register/login, create a personal profile, upload a private PDF CV (max 5 MB), browse & search live vacancies, apply with cover note, track application status and full application history. |
| **Company** | Register/login, build a company profile, submit it for admin approval, post/edit/open/close/delete vacancies once approved, review applicants and CVs, update applicant status with notes (full status timeline). |
| **Admin** | Separate secure login (bootstrapped from environment), manage all users (suspend/re-activate/delete), review & approve/reject companies with notes, add/edit/delete/close any job, view all applications and private CVs, manage application statuses, read the contact inbox. |

### Public pages
Home, About Us, All Jobs (search by keyword, category and location), Job Details, Login, Registration, Contact Us.

Every job listing shows: **Company, Position, Salary in SAR (range per month), Duty Hours, Location, Accommodation, Food and Iqama Requirements**, plus description, requirements, vacancies and work type.

### Security
- Passwords hashed with bcrypt (cost 12); session tokens are HMAC-signed, HttpOnly, SameSite=Lax cookies.
- Double-submit CSRF protection on every state-changing form.
- Role-based access control on every dashboard and API route (`/seeker`, `/company`, `/admin`).
- Helmet security headers with a strict Content-Security-Policy (no inline scripts/styles, no external origins).
- Rate limiting on login, registration and contact forms.
- Private CVs are stored outside the public web root and served only to the owner, the hiring company, or an administrator through `/secure/...` (never publicly listed or exposed).
- Every uploaded CV must be a genuine PDF and is renamed on storage; original filenames are sanitised.

## Run locally

Requires Node.js 20+ (works with any standard Node).

```bash
npm ci
cp .env.example .env   # optional – set ADMIN_EMAIL / ADMIN_PASSWORD
npm run dev            # http://localhost:3000
```

Or run in production mode:

```bash
npm run build   # asset + template compile check
npm start       # serves on 0.0.0.0:$PORT (default 3000)
```

## Required external setup (almost none)

| Variable | Purpose |
| --- | --- |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | **Required once for the admin portal**: at first startup, if no admin exists, these create the administrator account. Password must be at least 8 characters with a letter and a number. Set them in your hosting **Settings → Environment variables** (or `.env` locally). Once created, you can remove them if you wish. |
| `DATA_DIR` | Writable directory for the SQLite database, session secret and private CV uploads. Defaults to `./data`. On AppJet hosting the temporary filesystem is cleared on re-deploy, so for durable production data use a host with a persistent disk or back up `DATA_DIR`. |
| `SESSION_SECRET` | Optional fixed session signing secret. Auto-generated into `DATA_DIR/.session-secret` if omitted. |
| `PORT` | Port to listen on (provided automatically by AppJet). |

No email service, SMS gateway, payment provider or paid API is used.

## Tests

```bash
npm test    # end-to-end integration tests (node:test) against a temp database
```

The test suite boots the real Express app against a temporary data directory and exercises registration, login, CSRF, role isolation, company approval workflow, job posting and public listing, profile + PDF CV upload, applying, private CV authorization, status updates, admin management and contact messages.

## Project structure

```
src/server.js            Express app, routes, security middleware
src/store.js             sql.js SQLite persistence (users, profiles, companies, jobs, applications, messages)
src/lib/auth.js          Signed sessions, CSRF, role guards, flash messages
src/lib/validation.js    Input cleaning and validators
views/                   EJS templates (public, seeker/, company/, admin/, account/, partials/)
public/                  styles.css, app.js, favicon.svg
scripts/verify-assets.js Build-time asset/template check
tests/portal.test.js     End-to-end tests
```
