const crypto=require('node:crypto');
const {validateEdit,localNow}=require('./reservation-validation.cjs');
const {dayFor}=require('./public-reservations.cjs');
function hoursForDay(rules,date) {
  const day=dayFor(rules,date);
  if(!day||day.closed) return {date,closed:true};
  const valid=/^([01]\d|2[0-3]):[0-5]\d$/;
  if(!valid.test(day.open||'')||!valid.test(day.close||'')||day.close<=day.open) return {date,closed:true};
  return {date,closed:false,open:day.open,close:day.close};
}
function openAt(hours,time) {
  return !hours.closed&&time>=hours.open&&time<hours.close;
}
function reservationWhen(r) {
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:'UTC',weekday:'long',year:'numeric',month:'long',day:'numeric'}).format(new Date(r.date+'T12:00:00Z'));
  const [hour,minute]=r.time.split(':').map(Number);
  const time=(hour%12 || 12)+':'+String(minute).padStart(2,'0')+(hour<12?' AM':' PM');
  return {dateText:date,timeText:time};
}
function reservationSummary(r) {
  const {dateText,timeText}=reservationWhen(r);
  let customerMessage='Your reservation request for '+r.guests+' guests on '+dateText+' at '+timeText+' Calgary time is waiting for restaurant approval. It is not confirmed yet.';
  if(r.status==='confirmed') customerMessage='The restaurant confirmed your reservation for '+r.guests+' guests on '+dateText+' at '+timeText+' Calgary time.';
  if(r.status==='declined') customerMessage='The restaurant declined your reservation request.'+(r.reason?' Reason provided: '+r.reason:'');
  if(r.status==='cancelled') customerMessage='This reservation is cancelled.'+(r.cancellationReason?' Reason provided: '+r.cancellationReason:'');
  if(r.status==='arrived') customerMessage='The restaurant has marked the guests as arrived for this reservation.';
  if(r.status==='seated') customerMessage='The restaurant has seated your party. Enjoy your meal.';
  if(r.status==='completed') customerMessage='This visit is complete. Thank you for dining with Fifth Avenue Sushi.';
  if(r.status==='no_show') customerMessage='The restaurant has marked this reservation as a no-show. Please contact staff if this is incorrect.';
  return {found:true,needsSelection:false,reservationId:r.id,status:r.status,date:r.date,time:r.time,guests:r.guests,timezone:'America/Edmonton',customerMessage};
}
function supplied(v){return v!==undefined&&v!==null&&!(typeof v==='string'&&!v.trim());}
function locateReservation(store,args,callId,normalizeName,normalizePhone){
  const hasSelection=supplied(args.reservationId),hasPhone=supplied(args.phone);
  const phone=hasPhone?normalizePhone(args.phone):null;
  if(hasPhone&&!phone)throw Error('Provide a valid callback phone number used when booking.');
  if(!hasSelection&&!hasPhone){
    const reservation=store.list().find(r=>r.type==='reservation'&&r.vapiCallId===callId);
    if(!reservation)throw Error('For a reservation from an earlier call, ask for the callback phone number used when booking.');
    return {reservation};
  }
  if(hasSelection){
    if(typeof args.reservationId!=='string')throw Error('Invalid reservation selection.');
    let matches=store.list().filter(r=>r.type==='reservation'&&r.id===args.reservationId.trim().toUpperCase());
    // A bare reservationId is only trusted for the current call; callbacks must
    // also present the phone number the reservation was booked with.
    matches=phone?matches.filter(r=>normalizePhone(r.phone)===phone):matches.filter(r=>r.vapiCallId===callId);
    if(!matches.length)throw Error('No reservation matched those details. Check the phone number or contact staff.');
    return {reservation:matches[0]};
  }
  let matches=store.list().filter(r=>r.type==='reservation'&&normalizePhone(r.phone)===phone);
  if(supplied(args.name)){
    const customer=normalizeName(args.name);
    const named=matches.filter(r=>normalizeName(r.name)===customer);
    if(named.length)matches=named;
    else if(!customer.includes(' ')){
      const firstNameMatches=matches.filter(r=>normalizeName(r.name).split(' ')[0]===customer);
      if(new Set(firstNameMatches.map(r=>normalizeName(r.name))).size>1)throw Error('Please confirm the full name used for the reservation.');
      matches=firstNameMatches;
    } else matches=[];
  }
  if(!matches.length)throw Error('No reservation matched that phone number. Check it or contact staff.');
  if(matches.length>1)return {needsSelection:true,matches};
  return {reservation:matches[0]};
}
function handleReservationTool(store,name,args,callId,publish,normalizeName,normalizePhone) {
  if(name==='get_reservation_context') {
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Edmonton',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',weekday:'long',hourCycle:'h23'}).formatToParts(new Date()).map(p=>[p.type,p.value]));
    const rules=store.reservationRules.get();
    const today=parts.year+'-'+parts.month+'-'+parts.day,currentTime=parts.hour+':'+parts.minute;
    const todayHours=hoursForDay(rules,today);
    return {today,currentTime,weekday:parts.weekday,timezone:'America/Edmonton',isOpenNow:openAt(todayHours,currentTime),todayHours,acceptsRequests:true,availabilityChecked:false,durationMinutes:rules.durationMinutes,noShowGraceMinutes:rules.noShowMinutes,instruction:'You may collect and submit a reservation request even when the restaurant is currently closed. Call check_reservation_slot after collecting date, time and party size. When the slot is available, the reservation is confirmed automatically on submission. Only slots within the day\'s service hours are bookable: the start time must be at or after opening and before closing. Open or closed right now does not change whether a booking can be submitted. Explain the two-hour table duration, that reservations can start up until closing time, and automatic cancellation 15 minutes after the booked time unless staff marks the guests arrived. Hours may be unconfigured: do not invent them.'};
  }
  if(name==='check_reservation_slot'){
    validateEdit({...args,name:'Reservation request',phone:'5550101',note:''});
    const check=store.reservationCheck({date:args.date,time:args.time,tableCount:1});
    return {...check,dayHours:hoursForDay(store.reservationRules.get(),args.date),tableAssignment:'Provisional one-table estimate; restaurant staff must assign the correct number of tables for this party.'};
  }
  if(name==='submit_reservation_request') {
    if(args.customerConfirmed!==true) throw Error('Read back the name, phone, date, time, party size and notes, then obtain explicit approval before submitting.');
    const existing=store.list().find(r=>r.type==='reservation' && r.vapiCallId===callId);
    if(!existing){const check=store.reservationCheck({date:args.date,time:args.time,tableCount:1});if(!check.allowed)throw Error(check.customerMessage || check.warnings.join(' '));}
    const r=store.create({type:'reservation',name:args.name,phone:args.phone,date:args.date,time:args.time,guests:args.guests,note:args.note || '',requestKey:'vapi_res_'+crypto.createHash('sha256').update(callId).digest('hex')},{source:'vapi',callId});
    if(!existing)publish();
    return reservationSummary(r);
  }
  if(name==='cancel_reservation') {
    if(args.customerConfirmed===false) throw Error('Read back the reservation and obtain the caller’s explicit confirmation before cancelling it.');
    const found=locateReservation(store,args,callId,normalizeName,normalizePhone);
    if(found.needsSelection) return {
      found:true,needsSelection:true,status:'selection_required',
      candidates:found.matches.sort((a,b)=>b.createdAt-a.createdAt).slice(0,10).map(r=>({reservationId:r.id,date:r.date,time:r.time,guests:r.guests,status:r.status})),
      customerMessage:'I found more than one reservation with that phone number. Which date and time would you like to cancel?',
      instruction:'Matching reservations WERE found. Ask the caller to identify one by date and time, then call cancel_reservation again with the same phone number plus that reservationId. Never guess.'
    };
    const r=found.reservation;
    if(r.status==='cancelled') return {...reservationSummary(r),alreadyCancelled:true,customerMessage:'This reservation is already cancelled. Nothing else is needed.'};
    if(!['pending','confirmed'].includes(r.status)) throw Error('This reservation can no longer be cancelled by phone. Please contact the restaurant directly.');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!/^\d{2}:\d{2}$/.test(r.time)) throw Error('This reservation cannot be cancelled by phone. Please contact the restaurant directly.');
    if(r.date+'T'+r.time<=localNow()) throw Error('This reservation can no longer be cancelled because its booking time has arrived. Please contact the restaurant directly.');
    const reason=typeof args.reason==='string'&&args.reason.trim()?args.reason.trim().slice(0,300):'Cancelled by the customer by phone.';
    const cancelled=store.update(r.id,{revision:r.revision,action:'cancel_reservation',reason});
    publish();
    const {dateText,timeText}=reservationWhen(cancelled);
    return {...reservationSummary(cancelled),cancelled:true,customerMessage:'Your reservation for '+cancelled.guests+' guests on '+dateText+' at '+timeText+' Calgary time has been cancelled. No table is being held.'};
  }
  if(name==='get_reservation_status') {
    const found=locateReservation(store,args,callId,normalizeName,normalizePhone);
    if(found.needsSelection) return {found:true,needsSelection:true,candidates:found.matches.sort((a,b)=>b.createdAt-a.createdAt).slice(0,10).map(r=>({reservationId:r.id,date:r.date,time:r.time,guests:r.guests})),customerMessage:'I found more than one reservation under those details. Which date and time are you checking?',instruction:'After the caller identifies a candidate, call again with the SAME verified name and phone plus its reservationId. Do not guess or treat this as no match.'};
    return reservationSummary(found.reservation);
  }
  throw Error('Unsupported reservation tool.');
}
module.exports={handleReservationTool,reservationSummary,reservationWhen,locateReservation};
