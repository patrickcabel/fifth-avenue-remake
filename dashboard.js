(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const money = (cents) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(cents / 100);
  const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let requests = [], connected = false, busy = false;
  let view = "all", allScope = "today", historyType = "order", orderScope = "today", reservationScope = "today", decliningId, noticeTimer;
  // Older iPads lack AbortSignal.timeout; fall back to a manual abort.
  function fetchWithTimeout(url, options = {}, ms = 8000) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return fetch(url, { ...options, signal: AbortSignal.timeout(ms) });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
  }
  async function api(url, options = {}) {
    let response;
    try {
      response = await fetchWithTimeout(url, { ...options, headers: { "Content-Type": "application/json" } });
    } catch (error) {
      throw Error(error && error.name === "AbortError"
        ? "The server is taking too long to answer. Check the connection and try again."
        : "Cannot reach the restaurant server. Check the connection and try again.");
    }
    if(response.status===401){location.replace("/login.html");throw Error("Staff sign-in required.");}
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Could not save request.");
    return body;
  }
  async function refresh() {
    const incoming = await api("/api/requests");
    requests = incoming;
    connected = true;
    render();
  }
  async function decide(r, action, extra = {}) {
    if (busy || !connected) return false;
    busy = true; render();
    let saved = false;
    try {
      await api("/api/requests/" + r.id, { method: "PATCH", body: JSON.stringify({ revision:r.revision, action, ...extra }) });
      saved = true;
      await refresh();
      return true;
    } catch (error) {
      notify(saved ? "Decision saved, but the queue could not refresh. Reconnecting…" : error.message);
      try { await refresh(); } catch { connected = false; }
      return false;
    } finally { busy = false; render(); }
  }
  function clockTime(at) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton", hour: "numeric", minute: "2-digit" }).format(at) + " Calgary time";
  }
  function todayCalgary() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }
  function pickupTime(r) {
    const readyAt = r.readyAt || (r.acceptedAt && r.acceptedAt + r.minutes * 60000);
    return readyAt ? clockTime(readyAt) : "";
  }
  function notify(message) { $("#notice").textContent = message; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { $("#notice").textContent = ""; }, 6500); }
  function card(r) {
    const pending = r.status === "pending";
    const order = r.type === "order";
    const details = order ? '<div><strong>CONFIRMATION</strong> ' + escape(r.confirmationNumber || '—') + '</div><div><strong>FULFILLMENT</strong>' + escape(r.mode) + '</div><div><strong>PREPARATION</strong> ' + (r.preparingAt ? 'Started ' + escape(clockTime(r.preparingAt)) : 'Not started') + '</div><div><strong>ESTIMATED TIME</strong>' + escape(r.minutes) + ' minutes after acceptance' + (r.status !== 'pending' ? ' · ' + escape(pickupTime(r)) : '') + '</div>' : '<div><strong>PARTY SIZE</strong>' + escape(r.guests) + ' guests</div><div><strong>REQUESTED TABLE</strong>' + escape(r.date) + ' · ' + escape(r.time) + '</div>' + (r.referrer ? '<div><strong>HEARD VIA</strong>' + escape(r.referrer) + '</div>' : '');
    const items = order ? '<ul class="items">' + r.items.map(i => '<li><span>' + escape(i.qty) + ' × ' + escape(i.name) + (i.note ? '<small class="note" style="display:block">Request: ' + escape(i.note) + '</small>' : '') + '</span><span>' + money(i.qty * i.price) + '</span></li>').join("") + '</ul><div class="total"><span>Subtotal · before tax</span><strong>' + money(r.items.reduce((sum, i) => sum + i.qty * i.price, 0)) + '</strong></div>' : "";
    const timing = order ? '<label>Pickup ready in<select aria-label="Estimated time for ' + escape(r.id) + '" data-time="' + escape(r.id) + '">' + [15, 25, 30, 45, 60, 90].map(m => '<option value="' + m + '"' + (r.minutes === m ? ' selected' : '') + '>' + m + ' min</option>').join("") + '</select></label>' : '<span class="meta">Awaiting restaurant confirmation</span>';
    let actions = pending ? timing + '<button class="decline" data-action="decline" data-id="' + escape(r.id) + '">Decline</button><button class="primary" data-action="accept" data-id="' + escape(r.id) + '">' + (order ? "Accept order" : "Confirm reservation") + '</button>' : r.status === "accepted" ? '<span class="meta">Accepted · pickup by ' + escape(pickupTime(r)) + '</span><button class="primary" data-action="prepare" data-id="' + escape(r.id) + '">Start preparing</button>' : r.status === "preparing" ? '<span class="meta">Preparation started · pickup by ' + escape(pickupTime(r)) + '</span><button class="primary" data-action="ready" data-id="' + escape(r.id) + '">Mark ready for pickup</button>' : r.status === "ready" ? '<span class="meta">Ready at the counter · ' + escape(pickupTime(r)) + '</span><button class="primary" data-action="complete" data-id="' + escape(r.id) + '">Mark collected</button>' : '<span class="meta">' + (r.status === "cancelled" ? 'Cancelled: ' + escape(r.cancellationReason || 'No reason recorded.') : r.status === "declined" ? 'Reason: ' + escape(r.reason) : r.status === "confirmed" ? 'Restaurant confirmed this booking.' : 'Order completed.') + '</span>';
    if (!order) {
      const editable=['pending','confirmed'].includes(r.status);
      if(editable) actions+='<button class="secondary" data-action="edit_reservation" data-id="'+escape(r.id)+'">Edit reservation</button><button class="decline" data-action="cancel_reservation" data-id="'+escape(r.id)+'">Cancel reservation</button>';
      if(r.status==='confirmed' && r.date===todayCalgary()) actions+='<button class="primary" data-action="arrive" data-id="'+escape(r.id)+'">Mark arrived</button><button class="secondary" data-action="no_show" data-id="'+escape(r.id)+'">No-show</button>';
      if(r.status==='cancelled') actions='<span class="meta">Cancelled: '+escape(r.cancellationReason || '')+'</span>';
      if(r.status==='arrived') actions='<span class="meta">Guests marked as arrived.</span>';
      if(r.status==='no_show') actions='<span class="meta">Guests marked as a no-show.</span>';
      if(['confirmed','arrived'].includes(r.status) && r.date===todayCalgary()) actions+='<button class="primary" data-action="seat_party" data-id="'+escape(r.id)+'">Seat party</button>';
      if(r.status==='seated') actions='<span class="meta">Seated · open the host stand to move or finish this visit.</span>';
      if(r.status==='completed') actions='<span class="meta">Visit completed. Table marked for cleaning.</span>';
    }
    if(!order && r.reservationCheck) actions+='<p class="note">'+escape((r.tableCount || 1)+' table(s) · 2-hour window. '+r.reservationCheck.warnings.join(' '))+'</p>';
    return '<article class="card"><div class="card-top"><span class="type ' + r.type + '">' + (order ? '↗ Pickup order' : '◷ Table reservation') + ' · ' + escape(r.id) + '</span><span class="badge ' + r.status + '">' + (pending ? 'Needs attention' : r.status === "preparing" ? 'Preparing' : escape(r.status.replace(/_/g," "))) + '</span></div><h3>' + escape(r.name) + '</h3><div class="meta">' + escape(r.phone) + ' · ' + (r.source === 'vapi' ? 'Vapi phone agent' : r.source === 'staff' ? (order ? 'Staff-entered pickup request' : 'Staff-entered phone reservation') : r.source === 'website' ? (order ? 'Website pickup request' : 'Website reservation request') : 'Incoming request') + '</div><div class="details">' + details + '</div>' + (r.address ? '<p class="note">' + escape(r.address) + '</p>' : '') + items + '<p class="note">Guest note: ' + escape(r.note || "None") + '</p><div class="actions">' + actions + '</div></article>';
  }
  function render() {
    $("#connection").textContent = connected ? "Connected · restaurant database" : "Disconnected · reconnecting";
    $("#new-order").disabled = busy || !connected;
    $("#new-order").hidden = view === "reservation" || view === "history";
    $("#new-reservation").hidden = !["all","reservation"].includes(view);
    $("#new-reservation").disabled = busy || !connected;
    const pending = requests.filter(r => r.status === "pending");
    $("#pending-stat").textContent = pending.length;
    $("#active-stat").textContent = requests.filter(r => ["accepted", "preparing", "ready"].includes(r.status)).length;
    $("#reservation-stat").textContent = requests.filter(r => r.status === "confirmed").length;
    $("#all-count").textContent = pending.length;
    const hostView = view === "host";
    document.body.classList.toggle("host-mode", hostView);
    $("#host-count").textContent = requests.filter(r => r.type === "reservation" && ["confirmed","arrived"].includes(r.status)).length;
    $("#stats").hidden = hostView;
    $("#activity-panel").hidden = hostView;
    $("#queue-header").hidden = hostView;
    $("#queue-layout").hidden = hostView;
    $("#host-stand").hidden = !hostView;
    for (const type of ["order", "reservation"]) $("#" + type + "-count").textContent = pending.filter(r => r.type === type).length;
    $("#queue-title").textContent = ({ all: "All requests", order: "Pickup orders", reservation: "Reservations", history: "Request history" })[view] || "Host stand";
    const archived=['completed','declined','cancelled','arrived','no_show','seated'];
    const today = todayCalgary();
    const liveReservations = requests.filter(r => r.type === "reservation" && !archived.includes(r.status) && (r.status === "pending" || r.date >= today));
    const todayReservations = liveReservations.filter(r => r.status === "pending" || r.date === today);
    const upcomingReservations = liveReservations.filter(r => r.status !== "pending" && r.date > today);
    const pendingOrders = requests.filter(r => r.type === "order" && r.status === "pending");
    const activeOrders = requests.filter(r => r.type === "order" && ["accepted", "preparing", "ready"].includes(r.status));
    $("#reservation-count").textContent = liveReservations.length;
    $("#today-reservation-count").textContent = todayReservations.length;
    $("#upcoming-reservation-count").textContent = upcomingReservations.length;
    $("#today-order-count").textContent = pendingOrders.length;
    $("#upcoming-order-count").textContent = activeOrders.length;
    $("#today-all-count").textContent = pendingOrders.length + todayReservations.length;
    $("#upcoming-all-count").textContent = activeOrders.length + upcomingReservations.length;
    $('#history-filters').hidden=view!=='history';
    $('#all-scope').hidden=view!=='all';
    $('#all-scope-note').hidden=view!=='all';
    $('#pickup-scope').hidden=view!=='order';
    $('#pickup-scope-note').hidden=view!=='order';
    $('#reservation-scope').hidden=view!=='reservation';
    document.querySelectorAll('[data-all-scope]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.allScope===allScope)));
    document.querySelectorAll('[data-pickup-scope]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.pickupScope===orderScope)));
    document.querySelectorAll('[data-reservation-scope]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.reservationScope===reservationScope)));
    $('#pickup-history-count').textContent=requests.filter(r=>r.type==='order'&&archived.includes(r.status)).length;
    $('#reservation-history-count').textContent=requests.filter(r=>r.type==='reservation'&&archived.includes(r.status)).length;
    document.querySelectorAll('[data-history-type]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.historyType===historyType)));
    if(view==='history')$('#queue-title').textContent=historyType==='order'?'Pickup order history':'Reservation history';
    const query = $("#search").value.trim().toLowerCase();
    const matchesSearch = (r) => (r.name + " " + r.id + " " + r.phone + " " + (r.confirmationNumber || "")).toLowerCase().includes(query);
    const visible = requests.filter(r => {
      if (view === "history") return r.type === historyType && archived.includes(r.status) && matchesSearch(r);
      if (archived.includes(r.status)) return false;
      if (view !== "all" && view !== r.type) return false;
      if (view === "all") {
        // Pickup orders split by workflow; reservations split by scheduled date.
        // Keep legacy pending reservations in Today so staff can clear them.
        if (allScope === "today") {
          if (r.type === "order" && r.status !== "pending") return false;
          if (r.type === "reservation" && r.status !== "pending" && r.date !== today) return false;
        } else {
          if (r.type === "order" && !["accepted", "preparing", "ready"].includes(r.status)) return false;
          if (r.type === "reservation" && (r.status === "pending" || !(r.date > today))) return false;
        }
      }
      if (r.type === "order" && view === "order") {
        if (orderScope === "today" ? r.status !== "pending" : !["accepted", "preparing", "ready"].includes(r.status)) return false;
      }
      if (r.type === "reservation" && view === "reservation") {
        if (r.status === "pending") { if (reservationScope !== "today") return false; }
        else if (reservationScope === "today" ? r.date !== today : r.date <= today) return false;
      } else if (r.type === "reservation" && view !== "all" && r.status !== "pending" && r.date !== today) return false;
      return matchesSearch(r);
    });
    if (view === "reservation") {
      visible.sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending") || (a.date + " " + a.time).localeCompare(b.date + " " + b.time));
    } else if (view === "order" && orderScope === "upcoming") {
      const dueAt = (r) => r.readyAt || (r.acceptedAt && r.acceptedAt + r.minutes * 60000) || r.createdAt;
      visible.sort((a, b) => dueAt(a) - dueAt(b));
    } else {
      visible.sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending") || b.createdAt - a.createdAt);
    }
    let emptyMessage = 'All caught up. No requests in this queue.';
    if (query) emptyMessage = 'No matching requests.';
    else if (view === "all") emptyMessage = allScope === "today" ? 'No new pickup orders or reservations for today.' : 'No active pickup orders or future reservations.';
    else if (view === "order") emptyMessage = orderScope === "today" ? 'No new pickup orders awaiting acceptance.' : 'No pickup orders in progress.';
    else if (view === "reservation") emptyMessage = reservationScope === "today" ? 'No reservations booked for today.' : 'No upcoming reservations.';
    $("#queue").innerHTML = visible.length ? visible.map(card).join("") : '<div class="empty">' + emptyMessage + '</div>';
    document.querySelectorAll("#queue button, #queue select").forEach(el => el.disabled = busy || !connected);
    window.dispatchEvent(new CustomEvent("service-data",{detail:{requests,view,connected}}));
  }
  document.querySelectorAll("[data-view]").forEach(button => button.addEventListener("click", () => {
    view = button.dataset.view; document.querySelectorAll("[data-view]").forEach(b => { b.classList.toggle("active", b === button); b.setAttribute("aria-current", b === button ? "page" : "false"); }); render();
  }));
  document.querySelectorAll('[data-history-type]').forEach(button=>button.addEventListener('click',()=>{historyType=button.dataset.historyType;render();}));
  document.querySelectorAll('[data-all-scope]').forEach(button=>button.addEventListener('click',()=>{allScope=button.dataset.allScope;render();}));
  document.querySelectorAll('[data-pickup-scope]').forEach(button=>button.addEventListener('click',()=>{orderScope=button.dataset.pickupScope;render();}));
  document.querySelectorAll('[data-reservation-scope]').forEach(button=>button.addEventListener('click',()=>{reservationScope=button.dataset.reservationScope;render();}));
  $("#search").addEventListener("input", render);
  $("#queue").addEventListener("change", async event => {
    const r = requests.find(r => r.id === event.target.dataset.time);
    if (r) await decide(r, "time", { minutes:Number(event.target.value) });
  });
  $("#queue").addEventListener("click", async event => {
    const button = event.target.closest("[data-action]");
    if (!button || busy || !connected) return;
    const r = requests.find(r => r.id === button.dataset.id); if (!r) return;
    const action = button.dataset.action;
    if (action === "edit_reservation") { window.dispatchEvent(new CustomEvent("edit-reservation",{detail:{...r}})); return; }
    if (action === "seat_party") {
      document.querySelector('[data-view="host"]').click();
      window.dispatchEvent(new CustomEvent("host-select",{detail:{kind:"reservation",id:r.id}}));
      return;
    }
    if (["arrive","no_show"].includes(action) && !window.confirm(action === "arrive" ? "Mark these guests as arrived?" : "Mark this reservation as a no-show?")) return;
    if (action === "decline" || action === "cancel_reservation") {
      decliningId = { id:r.id, revision:r.revision, action };
      $("#decline-dialog h2").textContent=action === "cancel_reservation" ? "Cancel reservation" : "Decline request";
      $("#decline-dialog label").firstChild.textContent=action === "cancel_reservation" ? "Cancellation reason" : "Reason for declining";
      $("#decline-form button[type=submit]").textContent=action === "cancel_reservation" ? "Cancel reservation" : "Decline request";
      $("#decline-reason").value = ""; $("#decline-reason").setCustomValidity("");
      $("#decline-dialog").showModal(); $("#decline-reason").focus(); return;
    }
    if (await decide(r, action)) notify(r.id + " updated. Customer confirmation queued.");
  });
  $("#cancel-decline").addEventListener("click", () => $("#decline-dialog").close());
  $("#decline-form").addEventListener("submit", async event => {
    event.preventDefault();
    const reason = $("#decline-reason").value.trim();
    if (!reason) { $("#decline-reason").setCustomValidity("Enter a reason."); $("#decline-reason").reportValidity(); return; }
    if (await decide(decliningId, decliningId.action, {reason})) {
      $("#decline-dialog").close(); notify("Decision saved. Customer notification queued.");
    }
  });
  $("#decline-reason").addEventListener("input", event => event.target.setCustomValidity(""));
  window.addEventListener('review-requests',()=>{view='all';$('#search').value='';document.querySelectorAll('[data-view]').forEach(button=>{button.classList.toggle('active',button.dataset.view==='all');button.setAttribute('aria-current',button.dataset.view==='all'?'page':'false');});render();$('#queue-title').scrollIntoView({behavior:'smooth',block:'start'});});
  render();
  window.addEventListener("order-created", () => refresh().catch(() => { connected = false; render(); }));
  window.addEventListener("reservation-created", () => refresh().catch(() => { connected = false; render(); }));
  refresh().catch(() => notify("Cannot reach the restaurant server. It will retry automatically."));
  // Safety net: refetch even if an update signal was missed, for example after
  // the service restarted or a phone-agent write landed on another instance.
  setInterval(() => { if (document.hidden || busy) return; refresh().catch(() => { connected = false; render(); }); }, 20000);
  const updateQueue=()=>refresh().catch(()=>{connected=false;render();});
  window.addEventListener('service-connected',updateQueue);
  window.addEventListener('service-changed',updateQueue);
  window.addEventListener('service-offline',()=>{connected=false;render();});
})();
