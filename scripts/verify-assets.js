'use strict';

// Build-time asset check: ensures required server, view, and static files exist
// and that templates compile with EJS before deployment.

const fs = require('fs');
const path = require('path');
const ejs = require('ejs');

const root = path.resolve(__dirname, '..');
const required = [
  'src/server.js',
  'src/store.js',
  'src/lib/auth.js',
  'src/lib/validation.js',
  'public/css/styles.css',
  'public/js/app.js',
  'public/favicon.svg',
  'views/partials/head.ejs',
  'views/partials/footer.ejs',
  'views/partials/sidebar.ejs',
  'views/partials/job-card.ejs',
  'views/partials/errors.ejs',
  'views/partials/application-review.ejs',
  'views/home.ejs',
  'views/about.ejs',
  'views/jobs.ejs',
  'views/job-details.ejs',
  'views/login.ejs',
  'views/register.ejs',
  'views/contact.ejs',
  'views/error.ejs',
  'views/seeker/dashboard.ejs',
  'views/seeker/profile.ejs',
  'views/seeker/applications.ejs',
  'views/seeker/application.ejs',
  'views/company/dashboard.ejs',
  'views/company/profile.ejs',
  'views/company/job-form.ejs',
  'views/company/applicants.ejs',
  'views/company/application.ejs',
  'views/admin/dashboard.ejs',
  'views/admin/users.ejs',
  'views/admin/companies.ejs',
  'views/admin/company.ejs',
  'views/admin/jobs.ejs',
  'views/admin/job-form.ejs',
  'views/admin/applications.ejs',
  'views/admin/application.ejs',
  'views/admin/messages.ejs',
  'views/account/password.ejs',
];

const missing = required.filter((file) => !fs.existsSync(path.join(root, file)));
if (missing.length) {
  console.error('Missing required files:\n - ' + missing.join('\n - '));
  process.exit(1);
}

// Syntax-check server-side JavaScript.
const vm = require('vm');
for (const file of ['src/server.js', 'src/store.js', 'src/lib/auth.js', 'src/lib/validation.js', 'public/js/app.js']) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  try {
    new vm.Script(source, { filename: file });
  } catch (error) {
    console.error(`Syntax error in ${file}: ${error.message}`);
    process.exit(1);
  }
}

// Compile every EJS template (checks syntax, not runtime variables).
const viewDir = path.join(root, 'views');
const views = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.ejs')) views.push(full);
  }
})(viewDir);

for (const view of views) {
  try {
    const source = fs.readFileSync(view, 'utf8');
    ejs.compile(source, { filename: view });
  } catch (error) {
    console.error(`Template compile error in ${path.relative(root, view)}: ${error.message}`);
    process.exit(1);
  }
}

console.log(`AROZ WORKLINK asset check passed: ${required.length} required files present, ${views.length} templates compiled.`);
