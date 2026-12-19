// Attach a menu photo to a dish row without hand-editing menu.html.
//
//   node work/add-menu-thumb.cjs "Edamame" images/menu/edamame.jpg
//
// The image is inserted inside the matching <li>, before the dish name, so the
// row renders as [thumbnail] name + note .... price. Running it again for the
// same dish replaces the existing image source instead of duplicating it.

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const page = path.join(root, 'menu.html');
const [dish, image] = process.argv.slice(2);

if (!dish || !image) {
  console.error('Usage: node work/add-menu-thumb.cjs "Dish name" images/menu/photo.jpg');
  process.exit(1);
}

const escapedDish = dish.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapedImage = image.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const alt = dish.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

if (!fs.existsSync(path.join(root, image))) {
  console.error('Photo not found: ' + image);
  process.exit(1);
}
if (!image.startsWith('images/')) {
  console.error('Photos should live under images/menu/.');
  process.exit(1);
}

let html = fs.readFileSync(page, 'utf8');
const escapedName = escapedDish.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tag = '<img class="menu-item-thumb" src="' + escapedImage + '" alt="' + alt + '" width="56" height="56" loading="lazy" decoding="async">';

// Replace an existing thumbnail for this dish, otherwise insert one.
const existing = new RegExp('(<li>)(<img class="menu-item-thumb"[^>]*>)(<span>' + escapedName + '(?=[ <]))');
if (existing.test(html)) {
  html = html.replace(existing, '$1' + tag + '$3');
  fs.writeFileSync(page, html);
  console.log('Updated ' + dish + ' to use ' + image + '.');
  process.exit(0);
}

const pattern = new RegExp('<li><span>' + escapedName + '(?=[ <])', 'g');
const matches = html.match(pattern) || [];
if (matches.length === 0) {
  console.error('No menu row starts with "' + dish + '". Check the exact dish name.');
  process.exit(1);
}
if (matches.length > 1) {
  console.error('"' + dish + '" matches ' + matches.length + ' rows. Rename or disambiguate the dish first.');
  process.exit(1);
}

html = html.replace(pattern, '<li>' + tag + '<span>' + escapedDish);

fs.writeFileSync(page, html);
console.log('Attached ' + image + ' to ' + dish + '.');
