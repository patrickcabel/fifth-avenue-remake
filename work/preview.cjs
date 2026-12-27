const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const {hostingConfig}=require('../hosting-config.cjs');
const hosting=hostingConfig(process.env);
const {DemoAccess}=require('../demo-access.cjs');
if(hosting.publicOrigin && hosting.demoMode && !process.env.DEMO_PASSWORD)throw Error('Public demo hosting requires DEMO_MODE=true with a DEMO_PASSWORD.');
const demo=hosting.publicOrigin&&hosting.demoMode?new DemoAccess(process.env.DEMO_PASSWORD):null;
const root = path.resolve(__dirname, '..');
const marketingPages = new Set(['/index.html','/menu.html','/our-chef.html','/our-story.html','/karaoke.html','/location-hours.html','/faq.html','/happy-hour.html','/reservations.html']);
const {ServiceStore} = require('../service-store.cjs');
const store = new ServiceStore(process.env.DATA_FILE || path.join(root, 'work', 'data', 'requests.json'), {backend: hosting.databaseUrl ? 'postgres' : 'json'});
store.ready();
const {availability:publicReservationAvailability,withinServiceHours}=require('../public-reservations.cjs');
const reservationAttempts=new Map();
function clientIp(req){
  const forwarded=String(req.headers['x-forwarded-for']||'').split(',')[0].trim();
  return forwarded || req.socket.remoteAddress || 'unknown';
}
function reservationRateLimited(ip){
  const now=Date.now(),windowMs=10*60*1000,limit=5;
  const recent=(reservationAttempts.get(ip)||[]).filter(at=>now-at<windowMs);
  if(recent.length>=limit)return true;
  recent.push(now);reservationAttempts.set(ip,recent);
  if(reservationAttempts.size>500)for(const [key,times] of reservationAttempts)if(!times.length||now-times[times.length-1]>=windowMs)reservationAttempts.delete(key);
  return false;
}
const {StaffAuth}=require('../staff-auth.cjs');
const auth=new StaffAuth(path.join(path.dirname(store.file),'staff-account.json'),{backend:store.backend,pool:store.pool});
auth.secureCookies=!!hosting.publicOrigin;
if(demo && !auth.configured())auth.setupCode(process.env.DEMO_MANAGER_NAME || 'Demo Manager',process.env.DEMO_MANAGER_CODE,process.env.DEMO_MANAGER_PIN);
const {BackupManager}=require('../backup-manager.cjs');
const backups=new BackupManager(path.dirname(store.file),process.env.BACKUP_DIR || path.join(root,'backups'));
const postgresBackup=require('../postgres-backup.cjs');
function scheduledBackup(){try{backups.due();}catch{console.error('Automatic backup failed. Check the backup folder and available disk space.');}}
scheduledBackup();const backupTimer=setInterval(scheduledBackup,60000);backupTimer.unref?.();
const subscribers = new Set();
let changeRevision=0,sourceRevision=0;
const boot=Date.now().toString(36);
const publish = () => {changeRevision++;subscribers.forEach(client => client.write('data: changed\n\n'));};
function sweepNoShows(){try{if(store.autoCancelNoShows())publish();}catch{console.error('Automatic reservation cancellation could not save. It will retry.');}}
sweepNoShows();
const noShowTimer=setInterval(sweepNoShows,30000);noShowTimer.unref?.();
const notificationTimer=setInterval(async()=>{try{await store.processNotifications();}catch{console.error('Automatic notification retry could not save.');}},15000);notificationTimer.unref?.();
// Separate listener: forward only port 3002 to Vapi, never the staff dashboard.
const {createWebhookServer,recentToolCalls} = require('../vapi-webhook.cjs');
const webhook=createWebhookServer(store,publish,process.env.VAPI_WEBHOOK_SECRET);
if(!hosting.publicOrigin)webhook.listen(3002,process.env.BIND_HOST || '127.0.0.1',()=>console.log('Vapi tool listener: port 3002'));
const clients = new Set();
let reloadTimer;
fs.watch(root, (event, filename) => {
  if (!filename || !/\.(html|css|js|svg)$/.test(filename)) return;
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {sourceRevision++;clients.forEach(client => client.write('data: reload\n\n'));}, 150);
});
http.createServer(async (req, res) => {
  let name;
  try { name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { res.writeHead(400).end(); return; }
  if(!hosting.allowedHosts.has(req.headers.host)){res.writeHead(403).end();return;}
  if(hosting.publicOrigin && name==='/vapi/tools'){webhook.emit('request',req,res);return;}
  if(demo && name==='/demo/unlock'){
    const send=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
    if(req.method!=='POST')return send(405,{error:'POST required.'});
    if(!hosting.allowedOrigins.has(req.headers.origin))return send(403,{error:'Origin rejected.'});
    try{let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>4096)return send(413,{error:'Payload too large.'});}
      const input=JSON.parse(body);res.setHeader('Set-Cookie',demo.unlock(input.password,req.socket.remoteAddress));return send(200,{ok:true});
    }catch(e){return send(e.status||400,{error:e.status?e.message:'Invalid request.'});}
  }
  if(demo && name!=='/api/health' && !['/api/reservation-availability','/api/reservations'].includes(name) && (name.startsWith('/api/') || ['/', '/dashboard.html','/team.html','/login.html','/__reload'].includes(name)) && !demo.valid(req.headers.cookie)){
    if(name.startsWith('/api/')){res.writeHead(401,{'Content-Type':'application/json'}).end(JSON.stringify({error:'Open /demo-access.html to unlock this demo.'}));return;}
    res.writeHead(302,{'Location':'/demo-access.html','Cache-Control':'no-store'}).end();return;
  }
  const reservationApi = name === '/api/reservation-availability' || name === '/api/reservations';
  if (reservationApi) {
    res.setHeader('Vary', 'Origin');
    const origin = req.headers.origin;
    if (origin && hosting.allowedOrigins.has(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
      res.setHeader('Access-Control-Max-Age', '86400');
      res.writeHead(204);
      res.end();
      return;
    }
  }
  if (name.startsWith('/api/')) {
    const json = (status, body) => { res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'}); res.end(JSON.stringify(body)); };    const persist = async () => { try { await store.flush(); } catch (error) { console.error('Database save failed: ' + error.message); } };
    const persistAuth = async () => { try { await auth.flush(); } catch (error) { console.error('Staff account save failed: ' + error.message); } };
    // Development API: same-origin writes only, bound to loopback below.
    if (!hosting.allowedHosts.has(req.headers.host)) return json(403,{error:'Local access only.'});
    if(req.method==='GET' && name==='/api/health') return json(200,{ok:true,database:store.health()});
    await auth.ready();
    if(req.method==='GET' && name==='/api/auth/status') {
      const session=auth.session(req.headers.cookie);
      return json(200,{demoMode:hosting.demoMode,configured:auth.configured(),legacyLoginAvailable:!!auth.account,databaseBackend:store.backend,authenticated:!!session,...(session?{username:session.username,code:session.code || null,role:session.role,employeeId:session.employeeId || null}:{})});
    }
    if(['/api/auth/setup','/api/auth/login','/api/auth/logout'].includes(name)) {
      if(req.method!=='POST')return json(405,{error:'POST required.'});
      if(req.headers.origin && !hosting.allowedOrigins.has(req.headers.origin))return json(403,{error:'Origin rejected.'});
      if(!req.headers['content-type']?.startsWith('application/json'))return json(415,{error:'JSON required.'});
      try{
        let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>4096)return json(413,{error:'Payload too large.'});}
        let input;try{input=JSON.parse(body);}catch{return json(400,{error:'Invalid JSON.'});}
        if(!input || typeof input!=='object' || Array.isArray(input))return json(400,{error:'Invalid request.'});
        if(name==='/api/auth/logout'){
          const token=auth.token(req.headers.cookie);auth.logout(req.headers.cookie);
          for(const client of subscribers)if(client.staffToken===token){client.end();subscribers.delete(client);}
          res.setHeader('Set-Cookie',auth.clearCookie());return json(200,{ok:true});
        }
        if(name==='/api/auth/setup'){if(input.code!==undefined)auth.setupCode(input.name,input.code,input.pin);else auth.setup(input.username,input.password);await persistAuth();}
        const token=input.code!==undefined?auth.loginCode(input.code,input.pin,clientIp(req)):auth.login(input.username,input.password,clientIp(req));
        res.setHeader('Set-Cookie',auth.cookie(token));return json(200,{ok:true});
      }catch(e){return json(e.status || 400,{error:e.message});}
    }
    await store.ready();
    if(req.method==='GET' && name==='/api/reservation-availability'){
      const date=new URL(req.url,'http://localhost').searchParams.get('date') || '';
      const result=publicReservationAvailability(store,date);
      return result.error?json(400,{error:result.error}):json(200,result);
    }
    if(req.method==='POST' && name==='/api/reservations'){
      if(!req.headers.origin || !hosting.allowedOrigins.has(req.headers.origin))return json(403,{error:'Origin rejected.'});
      if(!req.headers['content-type']?.startsWith('application/json'))return json(415,{error:'JSON required.'});
      let body='';
      for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>16384)return json(413,{error:'Request too large.'});}
      let input;try{input=JSON.parse(body);}catch{return json(400,{error:'Invalid request.'});}
      if(!input||typeof input!=='object'||Array.isArray(input))return json(400,{error:'Invalid request.'});
      if(typeof input.company==='string'&&input.company.trim())return json(400,{error:'Request could not be sent.'});
      const email=typeof input.email==='string'?input.email.trim():'';
      if(email && (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)))return json(400,{error:'Enter a valid email address or leave it blank.'});
      const rules=store.reservationRules.get();
      if(!withinServiceHours(rules,input.date,input.time))return json(400,{error:'Choose a time within our reservation hours.'});
      const check=store.reservationCheck({date:input.date,time:input.time,guests:input.guests,tableCount:1});
      if(!check.allowed)return json(409,{error:'That time is no longer available. Please choose another time or call (825) 205-9668.'});
      const known=typeof input.requestKey==='string'&&store.list().some(r=>r.requestKey===input.requestKey);
      if(!known&&reservationRateLimited(clientIp(req)))return json(429,{error:'Too many requests. Please call the restaurant at (825) 205-9668.'});
      try{
        const r=store.create({type:'reservation',name:input.name,phone:input.phone,email,note:input.note,date:input.date,time:input.time,guests:input.guests,referrer:input.referrer,requestKey:input.requestKey},{source:'website'});
        await persist();publish();
        return json(201,{ok:true,id:r.id,date:r.date,time:r.time,guests:r.guests,status:r.status});
      }catch(error){return json(error.status || 400,{error:error.message});}
    }
    const staffSession=auth.session(req.headers.cookie);
    if(!staffSession)return json(401,{error:'Staff sign-in required.'});
    if(name.startsWith('/api/staff/accounts') && staffSession.role!=='manager')return json(403,{error:'Manager access required.'});
    if(req.method==='GET' && name==='/api/staff/accounts')return json(200,auth.codes.list());
    if(req.method==='GET' && name==='/api/updates')return json(200,{boot,revision:changeRevision,sourceRevision});
    if (req.method === 'GET' && name === '/api/requests') {sweepNoShows();return json(200,store.list().map(r=>r.type==='reservation'&&['pending','confirmed'].includes(r.status)?{...r,reservationCheck:store.reservationCheck(r)}:r));}
    if (req.method === 'GET' && name === '/api/notifications') return json(200,store.outbox.list());
    if (req.method === 'GET' && name === '/api/phone-agent') return json(200,recentToolCalls());
    if(req.method==='GET' && name==='/api/backups')return json(200,store.backend==='postgres'?{backend:'postgres',snapshots:[],total:0,latestBackupAt:null,lastError:null}:{backend:'json',...backups.status()});
    if(req.method==='GET' && name==='/api/backups/export'){
      if(staffSession.role!=='manager')return json(403,{error:'Manager access required.'});
      if(store.backend!=='postgres')return json(400,{error:'Database export is only available for hosted Postgres.'});
      try{
        const snapshot=await postgresBackup.exportDatabase(store.pool);
        const filename='fifth-avenue-db-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="'+filename+'"','Cache-Control':'no-store'});
        return res.end(JSON.stringify(snapshot));
      }catch(error){return json(500,{error:'Could not export the database: '+error.message});}
    }
    if(req.method==='GET' && name==='/api/reservation-rules')return json(200,store.reservationRules.get());
    if(req.method==='GET' && name==='/api/host'){sweepNoShows();return json(200,store.hostSnapshot(new URL(req.url,'http://localhost').searchParams.get('date') || undefined));}
    if (req.method === 'GET' && name === '/api/pickup-status') return json(200,store.pickup.get());
    const statusMatch=name.match(/^\/api\/requests\/([A-Z0-9-]+)$/);
    if(req.method==='GET' && statusMatch) {
      const r=store.list().find(r=>r.id===statusMatch[1]);
      return r?json(200,r):json(404,{error:'Request not found.'});
    }
    if (req.method === 'GET' && name === '/api/menu') return json(200,store.menu.list().filter(item=>item.available));
    if (req.method === 'GET' && name === '/api/staff/menu') return json(200,store.menu.list());
    if (req.method === 'GET' && name === '/api/events') {
      res.writeHead(200, {'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
      res.write(': connected\n\n'); res.staffToken=staffSession.token;subscribers.add(res);
      const timer = setInterval(()=>{if(!auth.session(req.headers.cookie)){res.end();subscribers.delete(res);clearInterval(timer);}else res.write(': keepalive\n\n');},20000);
      req.on('close',()=>{clearInterval(timer);subscribers.delete(res);}); return;
    }
    if (!['POST','PATCH'].includes(req.method)) return json(405,{error:'Method not allowed.'});
    if (req.headers.origin && !hosting.allowedOrigins.has(req.headers.origin)) return json(403,{error:'Origin rejected.'});
    if (!req.headers['content-type']?.startsWith('application/json')) return json(415,{error:'JSON required.'});
    try {
      let body = '';
      for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body)>32768) { const e = new Error('Request too large.'); e.status=413; throw e; } }
      let input; try { input = JSON.parse(body); } catch { throw new Error('Invalid JSON.'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid request.');
      if(req.method==='POST' && name==='/api/staff/accounts'){const created=auth.codes.create(input);await persistAuth();return json(201,created);}
      const staffMatch=name.match(/^\/api\/staff\/accounts\/([a-f0-9-]+)$/);
      if(req.method==='PATCH' && staffMatch){const updated=auth.codes.update(staffMatch[1],input,staffSession);await persistAuth();return json(200,updated);}
      if(req.method==='POST' && name==='/api/backups'){try{const copy=backups.create();return json(201,copy);}catch{backups.lastError='Backup failed. Check folder permissions and disk space.';return json(500,{error:backups.lastError});}}
      if(req.method==='PATCH' && name==='/api/reservation-rules'){const rules=store.reservationRules.update(input);await persist();publish();return json(200,rules);}
      if(req.method==='PATCH' && name==='/api/host/layout'){const layout=store.hostUpdateLayout(input);await persist();publish();return json(200,layout);}
      const tableMatch=name.match(/^\/api\/host\/tables\/([A-Za-z0-9_-]+)$/);
      if(req.method==='PATCH' && tableMatch){const table=store.hostSetTableDirty(tableMatch[1],input.dirty);await persist();publish();return json(200,table);}
      if(req.method==='POST' && name==='/api/host/waitlist'){const entry=store.hostAddWaitlist(input,{actor:{employeeId:staffSession.employeeId || null,code:staffSession.code || null,name:staffSession.username}});await persist();publish();return json(201,entry);}
      const waitlistMatch=name.match(/^\/api\/host\/waitlist\/([A-Z0-9-]+)$/);
      if(req.method==='PATCH' && waitlistMatch){const entry=store.hostUpdateWaitlist(waitlistMatch[1],input,{actor:{employeeId:staffSession.employeeId || null,code:staffSession.code || null,name:staffSession.username}});await persist();publish();return json(200,entry);}
      if(req.method==='POST' && name==='/api/reservation-check')return json(200,store.reservationCheck(input));
      if(req.method==='PATCH' && name==='/api/pickup-status') {const state=store.pickup.update(input);await persist();publish();return json(200,state);}
      const menuMatch = name.match(/^\/api\/staff\/menu\/([a-z0-9-]+)$/);
      if (req.method === 'PATCH' && menuMatch) { const item=store.menu.update(menuMatch[1],input); await persist(); publish(); return json(200,item); }
      if (req.method === 'POST' && name === '/api/requests') { const r=store.create(input,{actor:{employeeId:staffSession.employeeId || null,code:staffSession.code || null,name:staffSession.username}}); await persist(); publish(); return json(201,r); }
      const match = name.match(/^\/api\/requests\/([A-Z0-9-]+)$/);
      if (req.method === 'PATCH' && match) { const r=store.update(match[1],input,{actor:{employeeId:staffSession.employeeId || null,code:staffSession.code || null,name:staffSession.username}}); await persist(); publish(); return json(200,r); }
      return json(404,{error:'Endpoint not found.'});
    } catch(e) { return json(e.status || 400,{error:e.message}); }
  }
  if (name === '/__reload') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
    res.write(': connected\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (hosting.staticOrigin) {
    if (name === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('User-agent: *\nDisallow: /\n');
      return;
    }
    // Keep the staff host root as the dashboard entry point. Other public
    // marketing pages still redirect to the static site.
    if (hosting.publicOrigin && name !== '/' && marketingPages.has(name)) {
      const target = new URL(req.url, 'http://localhost');
      res.writeHead(301, { 'Location': hosting.staticOrigin + target.pathname + target.search, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
  }
  if(name==='/' || name==='/dashboard.html' || name==='/team.html'){
    const pageSession=auth.session(req.headers.cookie);
    if(!pageSession){res.writeHead(302,{'Location':'/login.html','Cache-Control':'no-store'});res.end();return;}
    if(name==='/team.html' && pageSession.role!=='manager'){res.writeHead(302,{'Location':'/dashboard.html','Cache-Control':'no-store'});res.end();return;}
  }
  const file = path.resolve(root, '.' + (name === '/' ? '/dashboard.html' : name));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  const relative = path.relative(root, file);
  const inImages = relative.startsWith('images' + path.sep);
  const allowed = inImages
    ? ['.jpg', '.jpeg', '.png', '.webp', '.avif']
    : ['.html', '.js', '.css', '.svg'];
  if (!allowed.includes(path.extname(file).toLowerCase()) || (relative.includes(path.sep) && !inImages)) { res.writeHead(404).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', ({'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.avif':'image/avif'})[path.extname(file).toLowerCase()] || 'application/octet-stream');
    res.end(data);
  });
}).listen(hosting.port, process.env.BIND_HOST || '127.0.0.1', () => console.log('Live preview: http://localhost:' + hosting.port + '/dashboard.html'));

