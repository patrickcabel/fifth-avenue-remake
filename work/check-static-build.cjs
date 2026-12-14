const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const build = path.join(__dirname, 'build-static.cjs');
const out = fs.mkdtempSync(path.join(__dirname, 'store-test-static-'));
const outSameOrigin = fs.mkdtempSync(path.join(__dirname, 'store-test-static-'));
const fixture = path.join(root, 'images', 'menu', '__test-thumb.png');
fs.mkdirSync(path.dirname(fixture), { recursive: true });
fs.writeFileSync(fixture, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));

const required = [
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
  'site-config.js',
  'robots.txt',
];

try {
  execFileSync(process.execPath, [build], {
    env: { ...process.env, STATIC_OUT: out, API_ORIGIN: 'https://fifth-avenue-demo.onrender.com' },
    stdio: 'ignore',
  });

  for (const name of required) assert.ok(fs.existsSync(path.join(out, name)), name + ' is published');
  assert.ok(!fs.existsSync(path.join(out, 'work')), 'server code is not published');
  assert.ok(!fs.existsSync(path.join(out, 'dashboard.html')), 'staff dashboard is not published');
  assert.ok(!fs.existsSync(path.join(out, 'login.html')), 'staff sign-in is not published');
  assert.ok(!fs.existsSync(path.join(out, 'package.json')), 'project metadata is not published');
  assert.match(
    fs.readFileSync(path.join(out, 'site-config.js'), 'utf8'),
    /https:\/\/fifth-avenue-demo\.onrender\.com/,
    'the static bundle points at the hosted API'
  );
  assert.match(fs.readFileSync(path.join(out, 'reservations.html'), 'utf8'), /site-config\.js/, 'the page loads the API config');
  assert.match(fs.readFileSync(path.join(out, 'reservations.js'), 'utf8'), /FIFTH_AVENUE_API/, 'the form reads the API base');
  assert.match(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8'), /Allow:/, 'the public site is indexable');
  assert.ok(fs.existsSync(path.join(out, 'images', 'menu', '__test-thumb.png')), 'menu photos are published');
  assert.ok(!fs.existsSync(path.join(out, 'images', 'menu', 'README.md')), 'photo notes are not published');
  assert.ok(fs.existsSync(path.join(out, 'images', 'deals', 'monday.png')), 'daily deal posters are published');
  assert.ok(fs.existsSync(path.join(out, 'images', 'new-hours.jpg')), 'new hours notice is published');
  assert.match(
    fs.readFileSync(path.join(out, 'index.html'), 'utf8'),
    /data-deals-carousel/,
    'the homepage features the daily deals carousel'
  );

  execFileSync(process.execPath, [build], {
    env: { ...process.env, STATIC_OUT: outSameOrigin, API_ORIGIN: '' },
    stdio: 'ignore',
  });
  assert.equal(
    fs.readFileSync(path.join(outSameOrigin, 'site-config.js'), 'utf8').trim(),
    'window.FIFTH_AVENUE_API = "";',
    'a local build keeps the API on the same origin'
  );

  console.log('PASS: static build publishes only marketing files with API config');
} finally {
  fs.rmSync(fixture, { force: true });
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(outSameOrigin, { recursive: true, force: true });
}
