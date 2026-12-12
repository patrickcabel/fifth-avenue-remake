const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {ServiceStore}=require('../service-store.cjs');
const {insertPending}=require('./legacy-pending.cjs');
const {NotificationOutbox}=require('../notification-outbox.cjs');
const {SCHEMA}=require('../database.cjs');
assert.ok(!/\bto\s+TEXT\b/i.test(SCHEMA),'schema must not use the reserved keyword "to" as a column name');
assert.ok(/recipient\s+(TEXT|JSONB)/i.test(SCHEMA),'schema must define the outbox recipient column');
assert.ok(/CREATE TABLE IF NOT EXISTS fifth_pickup_settings/i.test(SCHEMA),'schema must define the pickup settings table');
const dir=fs.mkdtempSync(path.join(__dirname,'store-test-notifications-'));
const futureDate=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
async function main(){
  const store=new ServiceStore(path.join(dir,'requests.json'));
  const miso=store.menu.list().find(i=>i.name==='Miso Soup');
  if(!miso)throw Error('Miso Soup missing from menu');
  const delivered=store.update(store.create({type:'order',name:'Pickup Guest',phone:'555-0101',mode:'Pickup',items:[{menuId:miso.id,qty:2,price:1,name:'Fake price',note:'Extra napkins'}]}).id,{revision:1,action:'accept'});
  assert.equal(delivered.status,'accepted');
  let entries=store.outbox.list();
  assert.equal(entries.length,1);
  assert.equal(entries[0].kind,'order_accepted');
  assert.equal(entries[0].status,'queued');
  assert.equal(entries[0].channel,'sms');
  assert.equal(entries[0].requestId,delivered.id);
  assert.equal(await store.processNotifications(async()=>true),1);
  entries=store.outbox.list();
  assert.equal(entries[0].status,'sent');
  assert.equal(entries[0].sentAt>0,true);
  assert.equal(store.list().find(r=>r.id===delivered.id).notified,true);
  assert.equal(await store.processNotifications(async()=>true),0);

  const ready=store.update(delivered.id,{revision:2,action:'ready'});
  assert.equal(ready.status,'ready');
  assert.equal(store.outbox.list().length,2);
  assert.equal(store.outbox.list()[1].kind,'order_ready');
  assert.equal(await store.processNotifications(async()=>true),1);

  const reservation=store.create({type:'reservation',name:'Table Guest',phone:'555-0102',guests:4,date:futureDate,time:'19:00'});
  const confirmed=reservation;
  assert.equal(confirmed.status,'confirmed');
  assert.equal(confirmed.events.at(-1).source,'auto');
  assert.equal(confirmed.confirmedAt>0,true);
  entries=store.outbox.list();
  assert.equal(entries.length,3);
  assert.equal(entries[2].kind,'reservation_confirmed');
  assert.equal(entries[2].message.requestedDate,reservation.date);
  assert.equal(entries[2].message.requestedTime,reservation.time);
  assert.equal(entries[2].message.confirmedAt,confirmed.confirmedAt);
  assert.equal(await store.processNotifications(async()=>true),1);

  const declinedReservation=insertPending(store,{type:'reservation',source:'staff',name:'Declined Guest',phone:'555-0103',guests:2,date:futureDate,time:'18:00'});
  assert.equal(store.update(declinedReservation.id,{revision:1,action:'decline',reason:'Fully booked'}).status,'declined');
  assert.equal(store.outbox.list()[3].kind,'reservation_declined');
  assert.equal(store.outbox.list()[3].message.reason,'Fully booked');
  assert.equal(await store.processNotifications(async()=>true),1);

  const cancelledReservation=store.create({type:'reservation',source:'staff',name:'Cancelled Guest',phone:'555-0104',guests:2,date:futureDate,time:'17:00'});
  assert.equal(store.update(cancelledReservation.id,{revision:1,action:'cancel_reservation',reason:'Private event'}).status,'cancelled');
  assert.equal(store.outbox.list()[4].kind,'reservation_cancelled');
  assert.equal(store.outbox.list()[4].message.reason,'Private event');
  assert.equal(await store.processNotifications(async()=>true),1);

  assert.equal(store.update(delivered.id,{revision:3,action:'complete'}).status,'completed');
  assert.equal(store.outbox.list().length,5);

  const cancelledOrder=store.create({type:'order',name:'Cancel Guest',phone:'555-0107',mode:'Pickup',items:[{menuId:miso.id,qty:1}]});
  assert.equal(store.update(cancelledOrder.id,{revision:1,action:'cancel_order',reason:'Changed plans'}).status,'cancelled');
  const cancelledEntry=store.outbox.list().find(entry=>entry.requestId===cancelledOrder.id);
  assert.equal(cancelledEntry.kind,'order_cancelled');
  assert.equal(cancelledEntry.message.reason,'Changed plans');
  assert.equal(await store.processNotifications(async()=>true),1);

  const restarted=new ServiceStore(path.join(dir,'requests.json'));
  assert.equal(restarted.outbox.list().length,6);
  assert.equal(restarted.list().find(r=>r.id===delivered.id).notified,true);

  const retryOutbox=new NotificationOutbox(path.join(dir,'notifications-retry.json'),{send:async()=>false});
  const retried=retryOutbox.enqueue({request:{id:'RES-RETRY',type:'reservation',name:'Retry Guest',phone:'555-0105',email:''},kind:'reservation_confirmed',channel:'email',message:{}});
  assert.equal((await retryOutbox.run({send:async()=>false})).length,0);
  let record=retryOutbox.list()[0];
  assert.equal(record.id,retried.id);
  assert.equal(record.status,'queued');
  assert.equal(record.attempts,1);
  await retryOutbox.run({send:async()=>false});
  record=retryOutbox.list()[0];
  assert.equal(record.attempts,2);
  assert.equal(record.status,'queued');
  await retryOutbox.run({send:async()=>false});
  record=retryOutbox.list()[0];
  assert.equal(record.attempts,3);
  assert.equal(record.status,'failed');
  assert.ok(record.lastError);
  assert.equal((await retryOutbox.run({send:async()=>false})).length,0);
  console.log('PASS: customer confirmation outbox, requested-versus-confirmed times, notified flag, order cancellation notice, retry lifecycle');
}
async function delivery() {
  const http=require('node:http');
  const received=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',chunk=>{body+=chunk;});req.on('end',()=>{received.push(JSON.parse(body));res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true}));});});
  await new Promise(resolve=>{server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();
  const port=address && typeof address==='object' ? address.port : 0;
  const previous=process.env.NOTIFICATION_WEBHOOK_URL;
  process.env.NOTIFICATION_WEBHOOK_URL='http://127.0.0.1:'+port+'/notifications';
  try {
    const outbox=new NotificationOutbox(path.join(dir,'notifications-webhook.json'));
    const entry=outbox.enqueue({request:{id:'RES-DELIVER',type:'reservation',name:'Delivery Guest',phone:'555-0106',email:'delivery@example.com'},kind:'reservation_confirmed',channel:'email',message:{kind:'reservation_confirmed',requestedDate:futureDate,requestedTime:'19:00',guests:2,confirmedAt:Date.now()}});
    const sent=await outbox.run({});
    assert.equal(sent.length,1);
    assert.equal(outbox.list()[0].status,'sent');
    assert.equal(outbox.list()[0].attempts,1);
    assert.equal(received.length,1);
    assert.equal(received[0].entry.kind,'reservation_confirmed');
    assert.equal(received[0].entry.to.email,'delivery@example.com');
  } finally {
    delete process.env.NOTIFICATION_WEBHOOK_URL;
    await new Promise(resolve=>{server.closeAllConnections?.();server.close(()=>resolve());});
  }
}
delivery().then(()=>{},(error)=>{console.error(error);process.exitCode=1;}).then(()=>fs.rmSync(dir,{recursive:true,force:true}));
main().then(()=>{fs.rmSync(dir,{recursive:true,force:true});},(error)=>{fs.rmSync(dir,{recursive:true,force:true});console.error(error);process.exitCode=1;});
