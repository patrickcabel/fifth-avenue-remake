const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {MenuStore} = require('./menu-store.cjs');
const {PickupSettings} = require('./pickup-settings.cjs');
const {NotificationOutbox} = require('./notification-outbox.cjs');
const {validateEdit,localNow}=require('./reservation-validation.cjs');
const {ReservationRules,stamp}=require('./reservation-rules.cjs');
const {HostStore,FIFTH_AVENUE_FLOOR,LEGACY_PLACEHOLDER_TABLE_IDS}=require('./host-store.cjs');
const {WriteQueue} = require('./write-queue.cjs');
const database = require('./database.cjs');

const COLUMNS = [
  'id','type','name','phone','email','note','status','guests','date','time',
  'table_count','duration_minutes','mode','minutes','address','vapi_call_id',
  'request_key','fingerprint','confirmed_at','accepted_at','ready_at','arrived_at',
  'no_show_at','cancelled_at','cancellation_reason','notified','source','timezone',
  'reason','subtotal','items','marked_ready_at','collected_at','created_at','updated_at','revision',
  'confirmation_number','preparing_at','seated_at','completed_at','table_ids'
];

const numeric = (value) => value === null || value === undefined ? null : Number(value);

function requestRow(r) {
  return [
    r.id, r.type, r.name, r.phone, r.email ?? null, r.note ?? '', r.status,
    numeric(r.guests), r.date ?? null, r.time ?? null,
    numeric(r.tableCount), numeric(r.durationMinutes), r.mode ?? null, numeric(r.minutes), r.address ?? null, r.vapiCallId ?? null,
    r.requestKey ?? null, r.fingerprint ?? null, numeric(r.confirmedAt), numeric(r.acceptedAt), numeric(r.readyAt), numeric(r.arrivedAt),
    numeric(r.noShowAt), numeric(r.cancelledAt), r.cancellationReason ?? null, typeof r.notified === 'boolean' ? r.notified : null, r.source ?? null, r.timezone ?? null,
    r.reason ?? null, numeric(r.subtotal), Array.isArray(r.items) ? JSON.stringify(r.items) : null, numeric(r.markedReadyAt), numeric(r.collectedAt),
    numeric(r.createdAt), numeric(r.updatedAt ?? r.createdAt), r.revision,
    r.confirmationNumber ?? null, numeric(r.preparingAt), numeric(r.seatedAt), numeric(r.completedAt),
    Array.isArray(r.tableIds) ? JSON.stringify(r.tableIds) : null
  ];
}

function eventFromRow(row) {
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const event = { ...payload, action: row.action, at: Number(row.at) };
  if (event.actor === undefined && row.actor) event.actor = row.actor;
  if (event.actorCode === undefined && row.actor_code) event.actorCode = row.actor_code;
  if (event.reason === undefined && row.reason !== null) event.reason = row.reason;
  if (event.minutes === undefined && row.minutes !== null) event.minutes = row.minutes;
  return event;
}

function recordFromRow(row, events) {
  const r = {
    id: row.id,
    type: row.type,
    name: row.name,
    phone: row.phone,
    note: row.note ?? '',
    status: row.status,
    createdAt: Number(row.created_at),
    revision: row.revision,
    events: events || [],
  };
  if (row.email !== null) r.email = row.email;
  if (row.guests !== null) r.guests = Number(row.guests);
  if (row.date !== null) r.date = row.date;
  if (row.time !== null) r.time = row.time;
  if (row.table_count !== null) r.tableCount = Number(row.table_count);
  if (row.duration_minutes !== null) r.durationMinutes = Number(row.duration_minutes);
  if (row.mode !== null) r.mode = row.mode;
  if (row.minutes !== null) r.minutes = Number(row.minutes);
  if (row.address !== null) r.address = row.address;
  if (row.vapi_call_id !== null) r.vapiCallId = row.vapi_call_id;
  if (row.request_key !== null) r.requestKey = row.request_key;
  if (row.fingerprint !== null) r.fingerprint = row.fingerprint;
  if (row.confirmed_at !== null) r.confirmedAt = Number(row.confirmed_at);
  if (row.accepted_at !== null) r.acceptedAt = Number(row.accepted_at);
  if (row.ready_at !== null) r.readyAt = Number(row.ready_at);
  if (row.arrived_at !== null) r.arrivedAt = Number(row.arrived_at);
  if (row.no_show_at !== null) r.noShowAt = Number(row.no_show_at);
  if (row.cancelled_at !== null) r.cancelledAt = Number(row.cancelled_at);
  if (row.cancellation_reason !== null) r.cancellationReason = row.cancellation_reason;
  if (typeof row.notified === 'boolean') r.notified = row.notified;
  if (row.source !== null) r.source = row.source;
  if (row.timezone !== null) r.timezone = row.timezone;
  if (row.reason !== null) r.reason = row.reason;
  if (row.subtotal !== null) r.subtotal = Number(row.subtotal);
  if (Array.isArray(row.items)) r.items = row.items;
  if (row.marked_ready_at !== null) r.markedReadyAt = Number(row.marked_ready_at);
  if (row.collected_at !== null) r.collectedAt = Number(row.collected_at);
  if (row.updated_at !== null) r.updatedAt = Number(row.updated_at);
  if (row.confirmation_number != null) r.confirmationNumber = row.confirmation_number;
  if (row.preparing_at != null) r.preparingAt = Number(row.preparing_at);
  if (row.seated_at != null) r.seatedAt = Number(row.seated_at);
  if (row.completed_at != null) r.completedAt = Number(row.completed_at);
  if (Array.isArray(row.table_ids)) r.tableIds = row.table_ids;
  return r;
}

class ServiceStore {
  constructor(file, options = {}) {
    this.file = file;
    this.backend = options.backend || (process.env.DATABASE_URL ? 'postgres' : 'json');
    this.pool = this.backend === 'postgres' ? (options.pool || database.createPool(process.env.DATABASE_URL)) : null;
    const storeOptions = { backend: this.backend, pool: this.pool };
    this.reservationRules=new ReservationRules(path.join(path.dirname(file),'reservation-rules.json'),storeOptions);
    this.host=new HostStore(path.join(path.dirname(file),'host-state.json'),storeOptions);
    this.menu = new MenuStore(path.join(path.dirname(file),'menu-availability.json'),storeOptions);
    this.pickup = new PickupSettings(path.join(path.dirname(file),'pickup-settings.json'),storeOptions);
    this.outbox = new NotificationOutbox(path.join(path.dirname(file),'notifications.json'),storeOptions);
    this.records = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    this.writes = new WriteQueue('Service requests');
    this.readyPromise = null;
    this.schemaReady = false;
    this.dbError = null;
    this.nextRetryAt = 0;
  }

  // The first build shipped a placeholder 30-table demo floor. Once the real
  // hand-drawn seatmap arrived, replace that untouched inventory automatically.
  // Never move a party that is already seated on a placeholder table.
  adoptFifthAvenueFloor() {
    const state = this.host.get();
    const ids = state.tables.map((table) => table.id).sort();
    if (
      ids.length !== LEGACY_PLACEHOLDER_TABLE_IDS.length ||
      ids.some((id, index) => id !== LEGACY_PLACEHOLDER_TABLE_IDS[index])
    ) return false;
    // Only a party that is actually sitting at a placeholder table blocks the
    // swap. A stale confirmed booking with an old table id must not freeze the
    // floor on the demo layout forever.
    const seatedOnPlaceholder = (tableIds) =>
      Array.isArray(tableIds) && tableIds.some((id) => LEGACY_PLACEHOLDER_TABLE_IDS.includes(id));
    const activeReservations = this.records.some(
      (record) => record.type === 'reservation' && record.status === 'seated' && seatedOnPlaceholder(record.tableIds)
    );
    const activeWalkins = state.waitlist.some(
      (entry) => entry.status === 'seated' && seatedOnPlaceholder(entry.tableIds)
    );
    if (activeReservations || activeWalkins) return false;
    try {
      this.host.updateLayout({
        revision: state.revision,
        zones: [...FIFTH_AVENUE_FLOOR.zones],
        tables: FIFTH_AVENUE_FLOOR.tables.map((table) => ({
          id: table.id,
          name: table.name,
          seats: table.seats,
          zone: table.zone,
          shape: table.shape,
          active: true,
        })),
      });
      console.log('Host floor replaced with the Fifth Avenue seatmap.');
      return true;
    } catch (error) {
      console.error('Host floor seatmap migration skipped: ' + error.message);
      return false;
    }
  }

  // Loads the schema and any stored state exactly once. Never throws: a broken
  // database degrades to in-memory records instead of taking the service down,
  // and a failed attempt is retried after a cooldown so a suspended database
  // that wakes up reconnects without a restart.
  ready() {
    if (this.backend !== 'postgres') {
      if (this.ensureConfirmationNumbers()) this.commit(this.records);
      this.adoptFifthAvenueFloor();
      return Promise.resolve(this);
    }
    if (this.readyPromise && (!this.dbError || Date.now() < this.nextRetryAt)) return this.readyPromise;
    this.nextRetryAt = Date.now() + 30000;
    this.readyPromise = (async () => {
      try {
        if (!this.schemaReady) {
          await this.pool.query(database.SCHEMA);
          this.schemaReady = true;
        }
        const stored = await this.loadRequests();
        if (stored.length) {
          this.records = stored;
        }
        // Orders created before confirmation numbers existed still need one,
        // and a fresh database may need seeding from local records.
        if (this.ensureConfirmationNumbers() || (!stored.length && this.records.length)) {
          await this.persist(this.records);
        }
        await Promise.all([this.menu.ready(), this.pickup.ready(), this.reservationRules.ready(), this.outbox.ready(), this.host.ready()]);
        this.adoptFifthAvenueFloor();
        this.dbError = null;
        console.log('Database schema ready. Loaded ' + this.records.length + ' requests.');
      } catch (error) {
        this.dbError = error && error.message ? error.message : 'Unknown database error.';
        console.error('Database startup failed. Continue with local records: ' + this.dbError);
        // Let the next attempt reload the dependent stores too.
        this.menu.readyPromise = null;
        this.pickup.readyPromise = null;
        this.reservationRules.readyPromise = null;
        this.outbox.readyPromise = null;
        this.host.readyPromise = null;
      }
      return this;
    })();
    return this.readyPromise;
  }

  async loadRequests() {
    const [requestResult, eventResult] = await Promise.all([
      this.pool.query('SELECT ' + COLUMNS.join(', ') + ' FROM fifth_requests ORDER BY created_at DESC'),
      this.pool.query('SELECT request_id, action, at, actor, actor_code, reason, minutes, payload FROM fifth_request_events ORDER BY at ASC, id ASC'),
    ]);
    const events = new Map();
    for (const row of eventResult.rows) {
      if (!events.has(row.request_id)) events.set(row.request_id, []);
      events.get(row.request_id).push(eventFromRow(row));
    }
    return requestResult.rows.map(row => recordFromRow(row, events.get(row.id)));
  }

  list() { return structuredClone(this.records); }
  // Used around a phone-agent call: if the durable write fails, memory is put
  // back the way it was so the dashboard and the database never disagree about
  // whether an order was cancelled.
  snapshot() { return structuredClone(this.records); }
  restore(records) { this.records = structuredClone(records); }
  confirmationNumbers(records=this.records) {
    return new Set(records.filter(r=>r.type==='order'&&typeof r.confirmationNumber==='string').map(r=>r.confirmationNumber));
  }
  allocateConfirmationNumber(records=this.records) {
    const used=this.confirmationNumbers(records);
    for(let attempt=0;attempt<10000;attempt++) {
      const number=String(crypto.randomInt(100000,1000000));
      if(!used.has(number)) return number;
    }
    throw Error('Unable to allocate an order confirmation number right now.');
  }
  ensureConfirmationNumbers(records=this.records) {
    let changed=false;
    for(const r of records) {
      if(r.type==='order' && !r.confirmationNumber) {
        r.confirmationNumber=this.allocateConfirmationNumber(records);
        changed=true;
      }
    }
    return changed;
  }
  reservationCheck(candidate){return this.reservationRules.check(candidate,this.records);}
  localDate(at=Date.now()){return localNow(at).slice(0,10);}
  turnStatus(minutesLeft){
    if(!Number.isFinite(minutesLeft))return null;
    if(minutesLeft<0)return 'overdue';
    if(minutesLeft<=15)return 'due';
    return 'on';
  }
  hostOccupiedTableIds(date=this.localDate(),exclude=null){
    const occupied=new Map();
    for(const r of this.records){
      if(r.type!=='reservation'||r.status!=='seated'||r.date!==date)continue;
      if(exclude&&exclude.kind==='reservation'&&exclude.id===r.id)continue;
      for(const id of r.tableIds||[])occupied.set(id,{kind:'reservation',id:r.id});
    }
    for(const entry of this.host.get().waitlist){
      if(entry.status!=='seated'||entry.date!==date)continue;
      if(exclude&&exclude.kind==='waitlist'&&exclude.id===entry.id)continue;
      for(const id of entry.tableIds||[])occupied.set(id,{kind:'waitlist',id:entry.id});
    }
    return occupied;
  }
  validateHostTables(tableIds,guests,date,exclude=null){
    if(!Array.isArray(tableIds)||!tableIds.length||tableIds.length>20)throw Error('Choose between 1 and 20 tables.');
    const unique=[...new Set(tableIds.map(id=>typeof id==='string'?id.trim():''))];
    if(unique.length!==tableIds.length||unique.some(id=>!id))throw Error('Choose valid tables.');
    const state=this.host.get();
    const tables=unique.map(id=>state.tables.find(table=>table.id===id));
    const missing=unique.find((id,index)=>!tables[index]);
    if(missing){const e=Error('Table '+missing+' no longer exists. Reload the floor.');e.status=409;throw e;}
    const inactive=tables.find(table=>!table.active);
    if(inactive)throw Error('Table '+inactive.name+' is not active.');
    const dirty=tables.find(table=>table.dirty);
    if(dirty)throw Error('Table '+dirty.name+' needs to be cleaned before seating.');
    const seats=tables.reduce((sum,table)=>sum+table.seats,0);
    if(seats<guests)throw Error('The selected tables seat '+seats+', but this party has '+guests+' guests.');
    const occupied=this.hostOccupiedTableIds(date,exclude);
    const clash=unique.find(id=>occupied.has(id));
    if(clash){const table=tables.find(item=>item.id===clash);throw Error('Table '+(table?table.name:clash)+' is already occupied.');}
    return tables;
  }
  requireSeatingDay(date){
    if(date!==this.localDate()){const e=Error('Seating is available for today’s service only.');e.status=409;throw e;}
  }
  hostSnapshot(date){
    const today=this.localDate();
    if(date===undefined||date===null||date==='')date=today;
    if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)){const e=Error('Choose a valid date.');e.status=400;throw e;}
    const parsed=new Date(date+'T12:00:00Z');
    if(!Number.isFinite(parsed.getTime())||parsed.toISOString().slice(0,10)!==date){const e=Error('Choose a valid date.');e.status=400;throw e;}
    const state=this.host.get(),rules=this.reservationRules.get(),now=Date.now(),local=localNow(now);
    const localStamp=stamp(local.slice(0,10),local.slice(11,16));
    const tableById=new Map(state.tables.map(table=>[table.id,table]));
    const tableName=id=>tableById.get(id)?.name||id;
    const reservations=this.records
      .filter(r=>r.type==='reservation'&&r.date===date&&!['declined','cancelled','no_show'].includes(r.status))
      .sort((a,b)=>String(a.time).localeCompare(String(b.time))||a.createdAt-b.createdAt)
      .map(r=>{
        const tableIds=Array.isArray(r.tableIds)?r.tableIds:[];
        const seatedAt=Number.isFinite(Number(r.seatedAt))?Number(r.seatedAt):null;
        const duration=r.durationMinutes||rules.durationMinutes;
        const endsAt=seatedAt?seatedAt+duration*60000:null;
        const minutesLeft=endsAt?Math.round((endsAt-now)/60000):null;
        const scheduled=stamp(r.date,r.time);
        const lateMinutes=r.status==='confirmed'&&scheduled!==null&&localStamp!==null&&localStamp>scheduled?Math.floor((localStamp-scheduled)/60000):0;
        return {...r,assignedTables:tableIds.map(tableName),endsAt,minutesLeft,turnStatus:this.turnStatus(minutesLeft),...(r.status==='arrived'?{waitMinutes:r.arrivedAt?Math.max(0,Math.floor((now-r.arrivedAt)/60000)):0}:{}),...(lateMinutes>0?{lateMinutes}:{})};
      });
    const waitlist=state.waitlist
      .filter(entry=>entry.date===date&&['waiting','seated'].includes(entry.status))
      .sort((a,b)=>a.createdAt-b.createdAt)
      .map(entry=>{
        const tableIds=Array.isArray(entry.tableIds)?entry.tableIds:[];
        const seatedAt=Number.isFinite(Number(entry.seatedAt))?Number(entry.seatedAt):null;
        const endsAt=seatedAt?seatedAt+rules.durationMinutes*60000:null;
        const minutesLeft=endsAt?Math.round((endsAt-now)/60000):null;
        return {...entry,tableIds,assignedTables:tableIds.map(tableName),seatedAt,endsAt,minutesLeft,turnStatus:this.turnStatus(minutesLeft),waitedMinutes:Math.max(0,Math.floor((now-entry.createdAt)/60000))};
      });
    const occupied=new Map();
    for(const r of reservations)if(r.status==='seated')for(const id of r.tableIds||[])occupied.set(id,{kind:'reservation',party:r});
    for(const entry of waitlist)if(entry.status==='seated')for(const id of entry.tableIds||[])occupied.set(id,{kind:'waitlist',party:entry});
    const tables=state.tables.map(table=>{
      const hit=table.active?occupied.get(table.id):null;
      const party=hit?{
        kind:hit.kind,id:hit.party.id,name:hit.party.name,phone:hit.party.phone,guests:hit.party.guests,
        status:hit.party.status,time:hit.party.time||null,seatedAt:hit.party.seatedAt,endsAt:hit.party.endsAt,
        minutesLeft:hit.party.minutesLeft,turnStatus:hit.party.turnStatus,tableIds:hit.party.tableIds||[],assignedTables:hit.party.assignedTables||[]
      }:null;
      return {...table,status:!table.active?'inactive':table.dirty?'dirty':party?'seated':'open',party};
    });
    const activeTables=tables.filter(table=>table.active);
    const seatedReservations=reservations.filter(r=>r.status==='seated');
    const seatedWaitlist=waitlist.filter(entry=>entry.status==='seated');
    const day=rules.hours[parsed.getUTCDay()];
    const service=day===null?{configured:false,closed:false,open:null,close:null}:day.closed?{configured:true,closed:true,open:null,close:null}:{configured:true,closed:false,open:day.open,close:day.close};
    return {
      date,today,isToday:date===today,now:local.slice(11,16),zones:state.zones,tables,reservations,waitlist,
      summary:{
        openTables:activeTables.filter(table=>table.status==='open').length,
        dirtyTables:activeTables.filter(table=>table.status==='dirty').length,
        seatedParties:seatedReservations.length+seatedWaitlist.length,
        guestsSeated:seatedReservations.reduce((sum,r)=>sum+(r.guests||0),0)+seatedWaitlist.reduce((sum,entry)=>sum+(entry.guests||0),0),
        waiting:waitlist.filter(entry=>entry.status==='waiting').length,
        waitingGuests:waitlist.filter(entry=>entry.status==='waiting').reduce((sum,entry)=>sum+(entry.guests||0),0),
        confirmed:reservations.filter(r=>r.status==='confirmed').length,
        arrived:reservations.filter(r=>r.status==='arrived').length,
        pending:reservations.filter(r=>r.status==='pending').length,
      },
      service,durationMinutes:rules.durationMinutes,noShowMinutes:rules.noShowMinutes,
      rulesRevision:rules.revision,floorRevision:state.revision,
    };
  }
  hostUpdateLayout(input){
    const nextIds=new Set((Array.isArray(input&&input.tables)?input.tables:[]).map(table=>table&&table.id).filter(Boolean));
    const removed=this.host.get().tables.filter(table=>!nextIds.has(table.id));
    const occupied=this.hostOccupiedTableIds(this.localDate());
    const busy=removed.find(table=>occupied.has(table.id));
    if(busy)throw Error('Table '+busy.name+' is occupied. Finish the visit before removing it.');
    return this.host.updateLayout(input);
  }
  hostSetTableDirty(id,dirty){
    const table=this.host.get().tables.find(item=>item.id===id);
    if(!table){const e=Error('Table not found.');e.status=404;throw e;}
    if(this.hostOccupiedTableIds(this.localDate()).has(id))throw Error('Table '+table.name+' is still occupied. Finish the visit first.');
    return this.host.setTableDirty(id,dirty===true,Date.now());
  }
  hostAddWaitlist(input,context={}){return this.host.addWaitlist(input,context);}
  hostUpdateWaitlist(id,input,context={}){
    const entry=this.host.get().waitlist.find(item=>item.id===id);
    if(!entry){const e=Error('Walk-in not found.');e.status=404;throw e;}
    if(!input||input.revision!==entry.revision){const e=Error('This walk-in changed in another tab. Reload before saving.');e.status=409;throw e;}
    if(input.action==='seat'||input.action==='move'){
      this.requireSeatingDay(entry.date);
      this.validateHostTables(input.tableIds,entry.guests,entry.date,{kind:'waitlist',id});
    }
    const updated=this.host.updateWaitlist(id,input,context);
    if(input.action==='complete')this.host.markTablesDirty(updated.tableIds,Date.now());
    return updated;
  }
  autoCancelNoShows(now=Date.now()){
    const records=this.list();let changed=0;
    for(const r of records)if(this.reservationRules.expired(r,now)){
      r.status='cancelled';r.cancelledAt=now;r.cancellationReason='Automatically cancelled: guests were not marked arrived within 15 minutes of the reservation time.';r.revision++;
      r.events.push({action:'auto_cancel_no_show',at:now,reason:r.cancellationReason});changed++;
    }
    if(changed)this.commit(records);
    return changed;
  }
  commit(records) {
    this.records = records;
    if (this.backend === 'postgres') {
      const snapshot = structuredClone(records);
      this.writes.push(() => this.persist(snapshot));
      return;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(records, null, 2));
    fs.renameSync(temporary, this.file);
  }
  async persist(records) {
    await database.withTransaction(this.pool, async (client) => {
      if (records.length) {
        const ids = records.map(r => r.id);
        // Events are derived from the records, so replace just these requests'
        // events instead of wiping the whole table.
        await client.query('DELETE FROM fifth_request_events WHERE request_id = ANY($1::text[])', [ids]);
        const values = [];
        const tuples = records.map(r => {
          const row = requestRow(r);
          const base = values.length;
          values.push(...row);
          return '(' + row.map((_, i) => '$' + (base + 1 + i)).join(', ') + ')';
        });
        const assignments = COLUMNS.filter(column => column !== 'id').map(column => column + ' = EXCLUDED.' + column).join(', ');
        // Upsert one row per request instead of replacing the whole table, and
        // never let an older revision overwrite a newer one. A stale process
        // (for example during a deploy overlap) can then no longer resurrect an
        // order that another process already cancelled.
        await client.query(
          'INSERT INTO fifth_requests (' + COLUMNS.join(', ') + ') VALUES ' + tuples.join(', ') +
          ' ON CONFLICT (id) DO UPDATE SET ' + assignments +
          ' WHERE fifth_requests.revision <= EXCLUDED.revision',
          values
        );
        const eventValues = [];
        const eventTuples = [];
        for (const r of records) {
          for (const e of (r.events || [])) {
            const base = eventValues.length;
            eventValues.push(r.id, e.action, e.at, e.actor || null, e.actorCode || e.actor_id || null, e.actorId || null, e.reason || null, e.minutes ?? null, JSON.stringify(e));
            eventTuples.push('(' + Array.from({ length: 9 }, (_, i) => '$' + (base + 1 + i)).join(', ') + ')');
          }
        }
        if (eventTuples.length) {
          await client.query('INSERT INTO fifth_request_events (request_id, action, at, actor, actor_code, actor_id, reason, minutes, payload) VALUES ' + eventTuples.join(', '), eventValues);
        }
      }
    });
  }
  create(input, context = {}) {
    if (!input || !['order','reservation'].includes(input.type)) throw new Error('Choose an order or reservation.');
    const requestKey=input.requestKey;
    const fingerprint=crypto.createHash('sha256').update(JSON.stringify({type:input.type,name:input.name,phone:input.phone,mode:input.mode,items:input.items,note:input.note,guests:input.guests,date:input.date,time:input.time,confirmed:input.confirmed,tableCount:input.tableCount})).digest('hex');
    if(requestKey !== undefined) {
      if(typeof requestKey !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(requestKey)) throw Error('Invalid request key.');
      const existing=this.records.find(r=>r.requestKey===requestKey);
      if(existing) {
        if(existing.fingerprint!==fingerprint) {const e=Error('This request key was already used for different details.');e.status=409;throw e;}
        return structuredClone(existing);
      }
    }
    if(input.type==='order' && this.pickup.get().paused) {const e=Error('Pickup orders are temporarily paused. Please try again later.');e.status=409;throw e;}
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100) throw new Error('Customer name is required.');
    if (typeof input.phone !== 'string' || !/^[+\d ()-]{7,25}$/.test(input.phone)) throw new Error('A valid phone number is required.');
    const r = {id:(input.type === 'order' ? 'ORD-' : 'RES-') + crypto.randomUUID().slice(0,8).toUpperCase(), type:input.type, name:input.name.trim(), phone:input.phone, note:String(input.note || '').slice(0,1000), status:'pending', createdAt:Date.now(), revision:1, events:[]};
    if(typeof input.email === 'string' && input.email.trim()) r.email = input.email.trim().slice(0,254);
    if(r.type === 'reservation' && typeof input.referrer === 'string' && input.referrer.trim()) r.referrer = input.referrer.trim().slice(0,40);
    if(requestKey) {r.requestKey=requestKey;r.fingerprint=fingerprint;}
    if(context.source === 'vapi') {r.vapiCallId=context.callId;}
    let acceptedBy=null;
    if (r.type === 'order') {
      if (input.mode !== 'Pickup') throw new Error('Only pickup orders are supported.');
      if (!Array.isArray(input.items) || !input.items.length || input.items.length > 50) throw new Error('Order items are required.');
      if (!input.items.every(i => i && typeof i.menuId === 'string' && Number.isInteger(i.qty) && i.qty > 0 && i.qty <= 99 && (i.note === undefined || (typeof i.note === 'string' && i.note.length <= 300)))) throw new Error('Invalid order items.');
      r.mode = 'Pickup'; r.minutes = 25;
      r.items = input.items.map(({menuId,qty,note})=>{
        const item=this.menu.list().find(item=>item.id === menuId && item.available);
        if (!item) throw new Error('A selected dish is sold out or no longer on the menu. Remove it before submitting.');
        return {menuId, name:item.name, qty, price:item.price, note:note?.trim() || ''};
      });
      r.subtotal = r.items.reduce((sum,i)=>sum + i.qty*i.price,0);
      r.source = context.source === 'vapi' ? 'vapi' : input.source === 'staff' ? 'staff' : 'simulation';
      r.confirmationNumber = this.allocateConfirmationNumber();
    } else {
      if (!Number.isInteger(input.guests) || input.guests < 1 || input.guests > 30 || typeof input.date !== 'string' || !input.date || typeof input.time !== 'string' || !input.time) throw new Error('Party size, date, and time are required.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw Error('Choose a valid reservation date and time.');
      const parsed=new Date(input.date+'T12:00:00Z');
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==input.date) throw Error('Choose a valid calendar date.');
      const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Edmonton',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(Date.now()).map(p=>[p.type,p.value]));
      const localNow=parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute;
      if (input.date+'T'+input.time <= localNow) throw Error('Choose a future date and time in Calgary.');
      if (input.confirmed !== undefined && typeof input.confirmed !== 'boolean') throw Error('Invalid reservation confirmation.');
      if (input.confirmed === true && input.source !== 'staff') throw Error('Only staff-entered reservations can be saved as confirmed.');
      r.guests = input.guests; r.date = input.date; r.time = input.time;
      r.source = context.source === 'vapi' ? 'vapi' : context.source === 'website' ? 'website' : input.source === 'staff' ? 'staff' : 'simulation';
      r.timezone='America/Edmonton';
      r.durationMinutes=120;r.tableCount=input.source==='staff'?(input.tableCount??1):1;
      if(!Number.isInteger(r.tableCount)||r.tableCount<1||r.tableCount>500)throw Error('Choose a valid table count.');
      if(input.confirmed===true){
        const check=this.reservationCheck(r);if(!check.allowed)throw Error(check.warnings.join(' '));
        r.status='confirmed';r.acceptedAt=Date.now();acceptedBy='staff';
      } else if(r.source!=='staff'){
        // Reservations arriving from an intake source (website, phone agent,
        // integration) are confirmed automatically when the slot passes the
        // service-hours and table-capacity check. Staff keep their explicit
        // Pending/Confirmed choice.
        const check=this.reservationCheck(r);
        if(check.allowed){r.status='confirmed';r.acceptedAt=Date.now();r.confirmedAt=r.acceptedAt;acceptedBy='auto';}
      }
    }
    r.events.push({action:'created', at:r.createdAt,...(context.actor?{actor:context.actor}:{})});
    if(r.type === 'reservation' && r.status === 'confirmed') r.events.push({action:'accept',at:r.acceptedAt,source:acceptedBy||'staff'});
    if(acceptedBy==='auto') this.enqueueCustomerNotifications(r,'accept',r.acceptedAt);
    this.commit([r,...this.records]);
    return r;
  }
  update(id, input, context = {}) {
    const records = this.list(), r = records.find(r=>r.id === id);
    if (!r) { const e = new Error('Request not found.'); e.status = 404; throw e; }
    if (input.revision !== r.revision) { const e = new Error('Another staff member changed this request. Review its latest status.'); e.status = 409; throw e; }
    const at = Date.now();
    let change;
    if(input.action==='edit_reservation' && r.type==='reservation' && ['pending','confirmed'].includes(r.status)) {
      const values=validateEdit(input);
      values.tableCount=input.tableCount??r.tableCount??1;
      if(!Number.isInteger(values.tableCount)||values.tableCount<1||values.tableCount>500)throw Error('Choose a valid table count.');
      if(r.status==='confirmed'){const check=this.reservationCheck({...r,...values});if(!check.allowed)throw Error(check.warnings.join(' '));}
      const before=Object.fromEntries(Object.keys(values).map(key=>[key,r[key]]));
      Object.assign(r,values);
      change={before,after:values};
      r.updatedAt=at;
    } else if(input.action==='cancel_reservation' && r.type==='reservation' && ['pending','confirmed'].includes(r.status)) {
      if(!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!/^\d{2}:\d{2}$/.test(r.time))throw Error('Correct this reservation date and time before cancelling.');
      if(r.date+'T'+r.time<=localNow(at))throw Error('This reservation can no longer be cancelled because its booking time has arrived.');
      if(typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>300)throw Error('A cancellation reason is required.');
      r.status='cancelled';r.cancellationReason=input.reason.trim();r.cancelledAt=at;
      change={reason:r.cancellationReason};
    } else if(input.action==='arrive' && r.type==='reservation' && r.status==='confirmed') {
      r.status='arrived';r.arrivedAt=at;r.updatedAt=at;
    } else if(input.action==='seat_reservation' && r.type==='reservation' && ['confirmed','arrived'].includes(r.status)) {
      this.requireSeatingDay(r.date);
      const tables=this.validateHostTables(input.tableIds,r.guests,r.date,{kind:'reservation',id:r.id});
      if(!r.arrivedAt)r.arrivedAt=at;
      r.status='seated';r.seatedAt=at;r.tableIds=tables.map(table=>table.id);r.updatedAt=at;
      change={tableIds:r.tableIds,seatedAt:at};
    } else if(input.action==='move_reservation' && r.type==='reservation' && r.status==='seated') {
      this.requireSeatingDay(r.date);
      const tables=this.validateHostTables(input.tableIds,r.guests,r.date,{kind:'reservation',id:r.id});
      r.tableIds=tables.map(table=>table.id);r.updatedAt=at;
      change={tableIds:r.tableIds};
    } else if(input.action==='complete_reservation' && r.type==='reservation' && r.status==='seated') {
      r.status='completed';r.completedAt=at;r.updatedAt=at;
      change={completedAt:at};
    } else if(input.action==='no_show' && r.type==='reservation' && r.status==='confirmed') {
      if(!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!/^\d{2}:\d{2}$/.test(r.time))throw Error('Correct this reservation date and time before marking a no-show.');
      if(r.date+'T'+r.time>localNow(at))throw Error('A reservation cannot be marked no-show before its scheduled time.');
      r.status='no_show';r.noShowAt=at;
    } else if (input.action === 'time' && r.type === 'order' && r.status === 'pending') {
      if (![15,25,30,45,60,90].includes(input.minutes)) throw new Error('Invalid preparation time.');
      r.minutes = input.minutes;
    } else if (input.action === 'accept' && r.status === 'pending') {
      if(r.type==='reservation'){const check=this.reservationCheck(r);if(!check.allowed)throw Error(check.warnings.join(' '));}
      r.status = r.type === 'order' ? 'accepted' : 'confirmed';
      r.acceptedAt = at;
      if (r.type === 'reservation') r.confirmedAt = at;
      if (r.type === 'order') r.readyAt = at + r.minutes * 60000;
    } else if (input.action === 'prepare' && r.type === 'order' && r.status === 'accepted') {
      r.status = 'preparing'; r.preparingAt = at;
    } else if (input.action === 'ready' && r.type === 'order' && ['accepted','preparing'].includes(r.status)) {
      r.status = 'ready'; r.markedReadyAt = at;
    } else if (input.action === 'complete' && r.type === 'order' && r.status === 'ready') {
      r.status = 'completed'; r.collectedAt = at;
    } else if (input.action === 'cancel_order' && r.type === 'order' && ['pending','accepted'].includes(r.status)) {
      if (input.reason !== undefined && (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 300)) throw Error('A cancellation reason must be 1–300 characters.');
      r.status = 'cancelled';
      r.cancellationReason = (input.reason || 'Cancelled by the customer by phone.').trim();
      r.cancelledAt = at;
      change = { reason: r.cancellationReason };
    } else if (input.action === 'cancel_order' && r.type === 'order' && ['preparing','ready','completed'].includes(r.status)) {
      throw Error('This order can no longer be cancelled because preparation has already begun.');
    } else if (input.action === 'decline' && r.status === 'pending') {
      if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 300) throw new Error('A decline reason is required.');
      r.status = 'declined'; r.reason = input.reason.trim();
    } else { const e = new Error('This action is not available for the current status.'); e.status = 409; throw e; }
    r.revision++;
    r.events.push({action:input.action, at, ...(context.actor?{actor:context.actor}:{}), ...(change || {}), ...(input.action === 'time' ? {minutes:r.minutes} : {}), ...(r.reason ? {reason:r.reason} : {})});
    this.enqueueCustomerNotifications(r, input.action, at);
    this.commit(records);
    if(input.action==='complete_reservation'&&r.type==='reservation')this.host.markTablesDirty(r.tableIds||[],at);
    return r;
  }
  customerNotificationKind(r, action) {
    if (r.type === 'reservation') {
      if (action === 'accept') return 'reservation_confirmed';
      if (action === 'decline') return 'reservation_declined';
      if (action === 'cancel' || action === 'cancel_reservation') return 'reservation_cancelled';
      return null;
    }
    if (r.type === 'order') {
      if (action === 'accept') return 'order_accepted';
      if (action === 'ready') return 'order_ready';
      if (action === 'cancel_order') return 'order_cancelled';
      return null;
    }
    return null;
  }
  customerNotificationMessage(r, kind, at) {
    if (kind === 'reservation_confirmed') return {kind, requestedDate: r.date, requestedTime: r.time, guests: r.guests, confirmedAt: r.confirmedAt || at};
    if (kind === 'reservation_declined') return {kind, requestedDate: r.date, requestedTime: r.time, reason: r.reason, declinedAt: at};
    if (kind === 'reservation_cancelled') return {kind, requestedDate: r.date, requestedTime: r.time, reason: r.cancellationReason, cancelledAt: r.cancelledAt};
    if (kind === 'order_accepted') return {kind, minutes: r.minutes, acceptedAt: r.acceptedAt, readyAt: r.readyAt || r.acceptedAt + r.minutes * 60000};
    if (kind === 'order_ready') return {kind, minutes: r.minutes, acceptedAt: r.acceptedAt, readyAt: r.readyAt || r.acceptedAt + r.minutes * 60000};
    if (kind === 'order_cancelled') return {kind, cancelledAt: r.cancelledAt || at, reason: r.cancellationReason};
    return {kind};
  }
  enqueueCustomerNotifications(r, action, at = Date.now()) {
    const kind = this.customerNotificationKind(r, action);
    if (!kind) return;
    this.outbox.enqueue({ request: r, kind, channel: r.type === 'order' ? 'sms' : 'email', message: this.customerNotificationMessage(r, kind, at) });
  }
  markNotified(id) {
    const r = this.records.find((x) => x.id === id);
    if (r) { r.notified = true; this.commit(this.records); }
    return r;
  }
  async processNotifications(send) { const delivered = await this.outbox.run({ send }); for (const entry of delivered) this.markNotified(entry.requestId); return delivered.length; }
  async flush() {
    await Promise.all([
      this.writes.flush(),
      this.menu.flush(),
      this.pickup.flush(),
      this.reservationRules.flush(),
      this.outbox.flush(),
      this.host.flush(),
    ]);
  }
  health() {
    const hostHealth = this.host.health();
    const pendingWrites = this.writes.pending + this.menu.writes.pending + this.pickup.writes.pending + this.reservationRules.writes.pending + this.outbox.writes.pending + hostHealth.pendingWrites;
    const lastWriteError = this.writes.lastError || this.menu.writes.lastError || this.pickup.writes.lastError || this.reservationRules.writes.lastError || this.outbox.writes.lastError || hostHealth.lastWriteError;
    return {
      backend: this.backend,
      ready: this.backend === 'json' ? true : (this.schemaReady && !this.dbError),
      pendingWrites,
      degraded: Boolean(this.dbError || lastWriteError),
    };
  }
}
module.exports = {ServiceStore};
