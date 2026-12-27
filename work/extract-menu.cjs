const fs = require('node:fs');
const html=fs.readFileSync('menu.html','utf8');
const clean=s=>s.replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const itemName=html=>clean(html.replace(/<span class="(?:menu-item-note|spicy-tag)">[\s\S]*?<\/span>/g,' '));
const items=[];
for (const category of html.matchAll(/<details class="menu-category" id="([^"]+)">([\s\S]*?)<\/details>/g)) {
  if(category[1]==='alcohol') continue;
  const title=clean(category[2].match(/<h2>([\s\S]*?)<\/h2>/)[1]);
  let index=0;
  for(const row of category[2].matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const price=row[1].match(/<data value="([\d.]+)">/);
    if(!price) continue;
    items.push({id:category[1]+'-'+(++index),category:title,name:itemName(row[1].slice(0,price.index)),price:Math.round(Number(price[1])*100),available:true});
  }
}
if(items.length<50) throw Error('Menu extraction incomplete');
fs.writeFileSync('menu-data.json',JSON.stringify(items,null,2)+'\n');
console.log('Extracted '+items.length+' menu items; alcohol excluded from pickup intake.');
