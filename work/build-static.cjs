const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const out = path.resolve(process.env.STATIC_OUT || path.join(root, 'dist'));
if (out === root || root.startsWith(out + path.sep)) {
  throw Error('Refusing to build the static site into the project root or an ancestor.');
}

const files = [
  'index.html',
  'menu.html',
  'our-chef.html',
  'our-story.html',
  'karaoke.html',
  'location-hours.html',
  'faq.html',
  'happy-hour.html',
  'reservations.html',
  'styles.css',
  'script.js',
  'reservations.js',
  'hours-notice.js',
  'favicon.svg',
  'chopsticks-cursor.svg',
];

let api = '';
const supplied = (process.env.API_ORIGIN || '').trim();
if (supplied) {
  let url;
  try {
    url = new URL(supplied);
  } catch {
    throw Error('API_ORIGIN must be a valid URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('API_ORIGIN must use HTTP or HTTPS.');
  api = url.origin;
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const name of files) {
  const source = path.join(root, name);
  if (!fs.existsSync(source)) throw Error('Missing marketing file: ' + name);
  fs.copyFileSync(source, path.join(out, name));
}

// Menu photos and other public imagery live under images/. Copy the tree so
// the static site serves the same thumbnails as the dev server.
const images = path.join(root, 'images');
if (fs.existsSync(images)) {
  fs.cpSync(images, path.join(out, 'images'), {
    recursive: true,
    filter: (source) => !source.endsWith('.md') && !path.basename(source).startsWith('.'),
  });
}

fs.writeFileSync(path.join(out, 'site-config.js'), 'window.FIFTH_AVENUE_API = ' + JSON.stringify(api) + ';\n');
fs.writeFileSync(path.join(out, 'robots.txt'), 'User-agent: *\nAllow: /\n');

console.log(
  'Static site built: ' +
    (files.length + 2) +
    ' files in ' +
    (path.relative(root, out) || out) +
    (api ? ' (API ' + api + ')' : ' (same-origin API)') +
    '.'
);
