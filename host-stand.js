/* OpenTable-style host stand: floor map, seating, turns and walk-in waitlist. */
(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const esc = (value) => String(value === undefined || value === null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const seatsText = (count) => count + (count === 1 ? " seat" : " seats");
  let snapshot = null;
  let loading = false;
  let busy = false;
  let selected = null;
  let selectedTables = new Set();
  let dragPayload = null;
  let messageTimer = null;
  let floorDraft = null;

  function message(text) {
    const node = $("#host-message");
    if (!node) return;
    node.textContent = text || "";
    clearTimeout(messageTimer);
    if (text) messageTimer = setTimeout(() => { node.textContent = ""; }, 7000);
  }

  async function api(url, options = {}) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000), headers: { "Content-Type": "application/json" } });
    if (response.status === 401) { location.replace("/login.html"); throw Error("Staff sign-in required."); }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(body.error || "The host stand could not save that change.");
    return body;
  }

  function localToday() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }

  function timeText(ms) {
    if (!Number.isFinite(Number(ms))) return "";
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton", hour: "numeric", minute: "2-digit" }).format(Number(ms));
  }

  function dateText(date) {
    const parsed = new Date(date + "T12:00:00Z");
    if (!Number.isFinite(parsed.getTime())) return date;
    return new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(parsed);
  }

  function partyByRef(ref) {
    if (!snapshot || !ref) return null;
    if (ref.kind === "reservation") return snapshot.reservations.find((r) => r.id === ref.id) || null;
    return snapshot.waitlist.find((entry) => entry.id === ref.id) || null;
  }

  function tableById(id) {
    return snapshot ? snapshot.tables.find((table) => table.id === id) || null : null;
  }

  function turnText(party) {
    if (!party || !Number.isFinite(Number(party.minutesLeft))) return "";
    const minutes = Number(party.minutesLeft);
    if (minutes < 0) return Math.abs(minutes) + " min over";
    if (minutes === 0) return "Turn due now";
    return minutes + " min left";
  }

  function turnClass(party) {
    if (!party || !party.turnStatus) return "";
    return "turn-" + party.turnStatus;
  }

  function selectedParty() {
    return partyByRef(selected);
  }

  function selectedSeats() {
    let seats = 0;
    for (const id of selectedTables) {
      const table = tableById(id);
      if (table) seats += table.seats;
    }
    return seats;
  }

  function resetSelection() {
    selected = null;
    selectedTables.clear();
  }

  function pruneSelection() {
    const party = selectedParty();
    if (selected && (!party || !["pending", "confirmed", "arrived", "seated"].includes(party.status))) { resetSelection(); return; }
    if (party) selected.mode = party.status === "seated" ? "move" : "seat";
    if (!snapshot) { resetSelection(); return; }
    for (const id of [...selectedTables]) {
      const table = tableById(id);
      if (!table || table.status !== "open") selectedTables.delete(id);
    }
  }

  async function load() {
    if (loading) return;
    loading = true;
    const previous = selected;
    try {
      snapshot = await api("/api/host");
      if (previous && !partyByRef(previous)) message("That booking is not part of today’s service. Seating opens on its reservation day.");
      pruneSelection();
      render();
    } catch (error) {
      message(error.message);
      render();
    } finally {
      loading = false;
    }
  }

  function renderSummary() {
    const node = $("#host-summary");
    if (!node) return;
    if (!snapshot) {
      node.innerHTML = '<p class="note">Loading today’s floor…</p>';
      return;
    }
    const s = snapshot.summary;
    const chips = [
      ["Open tables", s.openTables],
      ["Seated parties", s.seatedParties],
      ["Guests seated", s.guestsSeated],
      ["Waiting walk-ins", s.waiting + (s.waitingGuests ? " · " + s.waitingGuests + " guests" : "")],
      ["Confirmed", s.confirmed],
      ["Arrived", s.arrived],
      ["Dirty tables", s.dirtyTables],
    ];
    node.innerHTML = chips.map(([label, value]) => '<div><strong>' + esc(value) + '</strong><span>' + esc(label) + '</span></div>').join("");
  }

  function renderService() {
    const node = $("#host-service");
    if (!node) return;
    if (!snapshot) { node.textContent = "Today’s service"; return; }
    const service = snapshot.service;
    let status;
    if (!service.configured) status = "Service hours are not configured.";
    else if (service.closed) status = "Reservation service is closed today.";
    else status = "Reservation service " + service.open + "–" + service.close + " · tables held for " + snapshot.durationMinutes + " minutes";
    node.textContent = dateText(snapshot.date) + " · " + status + " · Calgary time";
  }

  function renderTimeline() {
    const node = $("#host-timeline");
    if (!node || !snapshot) return;
    const reservations = snapshot.reservations.filter((r) => ["confirmed", "arrived", "seated"].includes(r.status));
    if (!reservations.length) {
      node.innerHTML = '<p class="note">No confirmed reservations on this service day yet.</p>';
      return;
    }
    const service = snapshot.service;
    const startHour = service.configured && !service.closed ? Number(String(service.open).slice(0, 2)) : 11;
    const endHour = service.configured && !service.closed ? Math.max(startHour + 1, Number(String(service.close).slice(0, 2))) : 21;
    const rows = [];
    for (let hour = startHour; hour <= endHour; hour++) {
      const label = (hour % 12 || 12) + (hour < 12 ? " AM" : " PM");
      const parties = reservations.filter((r) => Number(String(r.time).slice(0, 2)) === hour);
      const blocks = parties.map((r) => {
        const status = r.status === "seated" ? "seated" : r.status === "arrived" ? "arrived" : r.lateMinutes ? "late" : "confirmed";
        return '<button type="button" class="host-slot ' + status + '" data-select-party data-kind="reservation" data-id="' + esc(r.id) + '" title="' + esc(r.name + " · " + r.guests + " guests") + '"><b>' + esc(r.time) + '</b><span>' + esc(r.name) + '</span><small>' + esc(r.guests) + ' guests' + (r.status === "seated" && r.assignedTables.length ? " · " + esc(r.assignedTables.join(" + ")) : "") + (r.lateMinutes ? " · " + esc(r.lateMinutes) + " min late" : "") + '</small></button>';
      }).join("");
      rows.push('<div class="host-timeline-row"><span class="host-timeline-hour">' + label + '</span><div class="host-timeline-slots">' + (blocks || '<span class="host-timeline-empty">—</span>') + '</div></div>');
    }
    node.innerHTML = rows.join("");
  }

  function reservationCard(r) {
    const isSelected = selected && selected.kind === "reservation" && selected.id === r.id;
    const pending = r.status === "pending";
    const seated = r.status === "seated";
    const late = r.lateMinutes ? '<span class="host-flag">' + esc(r.lateMinutes) + " min late</span>" : "";
    const actions = [];
    if (pending) actions.push('<span class="host-hint">Confirm on the service desk first</span>');
    else if (seated) actions.push('<span class="host-timer ' + turnClass(r) + '">' + esc(turnText(r)) + "</span>");
    else {
      if (r.status === "confirmed") actions.push('<button type="button" class="host-mini" data-arrive-id="' + esc(r.id) + '">Mark arrived</button>');
      actions.push('<button type="button" class="host-mini primary-mini" data-select-party data-kind="reservation" data-id="' + esc(r.id) + '">' + (isSelected ? "Selected" : "Select") + "</button>");
    }
    if (seated) actions.push('<button type="button" class="host-mini" data-select-party data-kind="reservation" data-id="' + esc(r.id) + '">' + (isSelected ? "Moving" : "Move") + "</button>");
    return '<article class="host-party ' + (isSelected ? "selected " : "") + (seated ? "seated " : "") + (pending ? "pending " : "") + '" draggable="' + (!pending && !seated) + '" data-drag-kind="reservation" data-drag-id="' + esc(r.id) + '">' +
      '<div class="host-party-top"><span class="host-party-time">' + esc(r.time) + "</span><span class=\"badge " + esc(r.status) + '">' + esc(r.status) + "</span></div>" +
      '<h4>' + esc(r.name) + "</h4>" +
      '<p class="host-party-meta">' + esc(r.guests) + " guests · " + esc(r.phone) + (r.tableCount > 1 ? " · " + esc(r.tableCount) + " tables booked" : "") + "</p>" +
      (seated && r.assignedTables.length ? '<p class="host-party-meta">' + esc(r.assignedTables.join(" + ")) + "</p>" : "") +
      (r.status === "arrived" && r.waitMinutes ? '<p class="host-party-meta">Waiting ' + esc(r.waitMinutes) + " min</p>" : "") +
      late +
      '<div class="host-party-actions">' + actions.join("") + "</div></article>";
  }

  function waitlistCard(entry) {
    const isSelected = selected && selected.kind === "waitlist" && selected.id === entry.id;
    const seated = entry.status === "seated";
    return '<article class="host-party ' + (isSelected ? "selected " : "") + (seated ? "seated " : "") + '" draggable="' + !seated + '" data-drag-kind="waitlist" data-drag-id="' + esc(entry.id) + '">' +
      '<div class="host-party-top"><span class="host-party-time">' + esc(entry.createdAt ? timeText(entry.createdAt) : "") + "</span><span class=\"host-flag\">" + (seated ? "Seated" : "Waited " + esc(entry.waitedMinutes) + " min") + "</span></div>" +
      '<h4>' + esc(entry.name) + "</h4>" +
      '<p class="host-party-meta">' + esc(entry.guests) + " guests · " + esc(entry.phone) + "</p>" +
      (seated
        ? '<p class="host-party-meta">' + esc((entry.assignedTables || []).join(" + ")) + " · " + esc(turnText(entry)) + "</p>"
        : '<label class="host-quote">Quote <input type="number" min="0" max="180" step="5" value="' + esc(entry.quotedMinutes) + '" data-quote-id="' + esc(entry.id) + '" data-revision="' + esc(entry.revision) + '"> min</label>') +
      '<div class="host-party-actions">' +
      (seated
        ? '<button type="button" class="host-mini" data-select-party data-kind="waitlist" data-id="' + esc(entry.id) + '">' + (isSelected ? "Moving" : "Move") + "</button>"
        : '<button type="button" class="host-mini" data-select-party data-kind="waitlist" data-id="' + esc(entry.id) + '">' + (isSelected ? "Selected" : "Select") + '</button><button type="button" class="host-mini" data-remove-id="' + esc(entry.id) + '" data-revision="' + esc(entry.revision) + '">Remove</button>') +
      "</div></article>";
  }

  function renderParties() {
    const node = $("#host-parties");
    if (!node || !snapshot) return;
    const reservations = snapshot.reservations.filter((r) => ["pending", "confirmed", "arrived"].includes(r.status));
    const seated = snapshot.reservations.filter((r) => r.status === "seated");
    node.innerHTML = (reservations.length
      ? reservations.map(reservationCard).join("")
      : '<p class="note">No reservations still waiting for a table.</p>') +
      (seated.length ? '<h4 class="host-subhead">Seated now</h4>' + seated.map(reservationCard).join("") : "");
    const count = $("#host-party-count");
    if (count) count.textContent = reservations.length + " booked · " + seated.length + " seated";
  }

  function renderWaitlist() {
    const node = $("#host-waitlist");
    if (!node || !snapshot) return;
    const waiting = snapshot.waitlist.filter((entry) => entry.status === "waiting");
    const seated = snapshot.waitlist.filter((entry) => entry.status === "seated");
    node.innerHTML = (waiting.length ? waiting.map(waitlistCard).join("") : '<p class="note">No walk-ins waiting.</p>') +
      (seated.length ? '<h4 class="host-subhead">Seated walk-ins</h4>' + seated.map(waitlistCard).join("") : "");
  }

  function tableCard(table) {
    const isSelected = selectedTables.has(table.id);
    const party = table.party;
    const classes = ["host-table", "status-" + table.status, isSelected ? "selected" : ""].join(" ");
    const timer = party ? '<span class="host-timer ' + turnClass(party) + '">' + esc(turnText(party)) + "</span>" : "";
    const actions = [];
    if (table.status === "seated" && party) {
      actions.push('<button type="button" class="host-mini" data-table-finish data-kind="' + esc(party.kind) + '" data-id="' + esc(party.id) + '" data-revision="' + esc(party.kind === "reservation" ? (partyById(party.id) || {}).revision : (waitlistById(party.id) || {}).revision) + '">Finish</button>');
      actions.push('<button type="button" class="host-mini" data-table-move data-kind="' + esc(party.kind) + '" data-id="' + esc(party.id) + '">Move</button>');
    } else if (table.status === "dirty") {
      actions.push('<button type="button" class="host-mini primary-mini" data-table-clean="' + esc(table.id) + '">Mark clean</button>');
    } else if (table.status === "open") {
      actions.push('<button type="button" class="host-mini" data-table-dirty="' + esc(table.id) + '">Dirty</button>');
    }
    return '<article class="' + classes + '" data-table-id="' + esc(table.id) + '" data-status="' + esc(table.status) + '" aria-label="Table ' + esc(table.name) + ", " + esc(seatsText(table.seats)) + ", " + esc(table.status) + '">' +
      '<div class="host-table-top"><strong>' + esc(table.name) + "</strong><span>" + esc(table.seats) + "</span></div>" +
      (party ? '<p class="host-table-party">' + esc(party.name) + "</p><p class=\"host-table-meta\">" + esc(party.guests) + " guests" + (party.tableIds.length > 1 ? " · combined" : "") + "</p>" : '<p class="host-table-meta">' + esc(table.status === "dirty" ? "Needs cleaning" : table.status === "inactive" ? "Not in service" : "Open") + "</p>") +
      timer + '<div class="host-table-actions">' + actions.join("") + "</div></article>";
  }

  function partyById(id) {
    return snapshot ? snapshot.reservations.find((r) => r.id === id) : null;
  }

  function waitlistById(id) {
    return snapshot ? snapshot.waitlist.find((entry) => entry.id === id) : null;
  }

  function renderFloor() {
    const node = $("#host-zones");
    if (!node || !snapshot) return;
    if (!snapshot.tables.length) {
      node.innerHTML = '<p class="note">No tables configured. Use “Edit floor” to add the first table.</p>';
      return;
    }
    node.innerHTML = snapshot.zones.map((zone) => {
      const tables = snapshot.tables.filter((table) => table.zone === zone);
      if (!tables.length) return "";
      const open = tables.filter((table) => table.status === "open").length;
      const seats = tables.filter((table) => table.status === "open").reduce((sum, table) => sum + table.seats, 0);
      return '<section class="host-zone"><div class="host-zone-head"><h4>' + esc(zone) + '</h4><span>' + esc(open) + " open · " + esc(seats) + " seats</span></div><div class=\"host-tables\">" + tables.map(tableCard).join("") + "</div></section>";
    }).join("");
  }

  function renderSeatPanel() {
    const node = $("#host-seat");
    if (!node) return;
    const party = selectedParty();
    if (!party) {
      node.innerHTML = '<p class="note">Select a reservation or walk-in, then choose one or more open tables. You can also drag a party onto a table.</p>';
      return;
    }
    const seats = selectedSeats();
    const ready = seats >= party.guests && selectedTables.size > 0;
    const moving = selected && selected.mode === "move";
    node.innerHTML = '<div class="host-seat-party"><strong>' + esc(party.name) + "</strong><span>" + esc(party.guests) + " guests · " + esc(selected.kind === "waitlist" ? "Walk-in" : "Reservation") + "</span></div>" +
      '<p class="host-party-meta">' + (selectedTables.size ? esc([...selectedTables].map((id) => tableById(id)?.name || id).join(" + ")) + " · " + esc(seatsText(seats)) : "No tables selected") + "</p>" +
      '<p class="host-capacity ' + (ready ? "ok" : seats ? "short" : "") + '">' + (ready ? "Capacity fits this party." : seats ? "Add " + esc(Math.max(0, party.guests - seats)) + " more seats or choose a larger table." : "Choose open table(s) on the floor.") + "</p>" +
      '<div class="host-seat-actions"><button type="button" class="secondary" data-clear-selection>Clear</button><button type="button" class="primary" data-seat-selected' + (ready ? "" : " disabled") + ">" + (moving ? "Move party" : "Seat party") + "</button></div>";
  }

  function render() {
    renderService();
    renderSummary();
    renderTimeline();
    renderParties();
    renderWaitlist();
    renderFloor();
    renderSeatPanel();
    $("#host-stand").classList.toggle("is-busy", busy || loading);
  }

  async function action(url, body) {
    if (busy) return false;
    busy = true;
    render();
    try {
      await api(url, { method: "PATCH", body: JSON.stringify(body) });
      await load();
      return true;
    } catch (error) {
      message(error.message);
      if (/reload|another tab|no longer exists/i.test(error.message)) await load();
      return false;
    } finally {
      busy = false;
      render();
    }
  }

  function selectParty(kind, id) {
    const ref = { kind, id };
    const party = partyByRef(ref);
    if (!party) return;
    if (selected && selected.kind === kind && selected.id === id) { resetSelection(); message(""); render(); return; }
    selected = { kind, id, mode: party.status === "seated" ? "move" : "seat" };
    selectedTables.clear();
    message(party.status === "seated" ? "Choose the new table(s), then move " + party.name + "." : "Choose table(s) for " + party.name + ".");
    render();
  }

  async function seatSelected() {
    const party = selectedParty();
    if (!party || !selectedTables.size) return;
    if (selectedSeats() < party.guests) { message("The selected tables do not seat this party yet."); return; }
    const tableIds = [...selectedTables];
    const moving = selected.mode === "move";
    if (moving && !window.confirm("Move " + party.name + " to " + tableIds.map((id) => tableById(id)?.name || id).join(" + ") + "?")) return;
    const saved = selected.kind === "reservation"
      ? await action("/api/requests/" + encodeURIComponent(party.id), { revision: party.revision, action: moving ? "move_reservation" : "seat_reservation", tableIds })
      : await action("/api/host/waitlist/" + encodeURIComponent(party.id), { revision: party.revision, action: moving ? "move" : "seat", tableIds });
    if (!saved) return;
    selected = null;
    selectedTables.clear();
    message(party.name + (moving ? " moved." : " seated."));
    render();
  }

  async function finishParty(kind, id, revision) {
    const party = partyByRef({ kind, id });
    if (!party) return;
    if (!window.confirm("Finish " + party.name + "’s visit? Their table(s) will be marked dirty for cleaning.")) return;
    const saved = kind === "reservation"
      ? await action("/api/requests/" + encodeURIComponent(id), { revision, action: "complete_reservation" })
      : await action("/api/host/waitlist/" + encodeURIComponent(id), { revision, action: "complete" });
    if (saved) message(party.name + "’s visit is complete. Tables marked for cleaning.");
  }

  function openFloorEditor() {
    if (!snapshot) return;
    floorDraft = {
      revision: snapshot.floorRevision,
      zones: [...snapshot.zones],
      tables: snapshot.tables.map((table) => ({ id: table.id, name: table.name, seats: table.seats, zone: table.zone, active: table.active })),
    };
    const zonesInput = $("#floor-zones");
    zonesInput.value = floorDraft.zones.join(", ");
    $("#floor-error").textContent = "";
    renderFloorEditor();
    $("#floor-dialog").showModal();
    zonesInput.focus();
  }

  function draftZones() {
    return ($("#floor-zones").value || "").split(",").map((zone) => zone.trim()).filter(Boolean);
  }

  function renderFloorEditor() {
    const list = $("#floor-tables");
    if (!list || !floorDraft) return;
    const zones = [...new Set(draftZones())];
    if (!zones.length) zones.push("Dining Room");
    for (const table of floorDraft.tables) if (!zones.includes(table.zone)) table.zone = zones[0];
    list.innerHTML = floorDraft.tables.map((table, index) => '<div class="floor-row" data-floor-row="' + index + '">' +
      '<label>Table name<input data-floor-field="name" value="' + esc(table.name) + '" maxlength="20" required></label>' +
      '<label>Seats<input data-floor-field="seats" type="number" min="1" max="30" value="' + esc(table.seats) + '" required></label>' +
      '<label>Zone<select data-floor-field="zone">' + zones.map((zone) => '<option value="' + esc(zone) + '"' + (zone === table.zone ? " selected" : "") + ">" + esc(zone) + "</option>").join("") + "</select></label>" +
      '<label class="floor-active"><input data-floor-field="active" type="checkbox"' + (table.active ? " checked" : "") + "> In service</label>" +
      '<button type="button" class="secondary floor-remove" data-floor-remove="' + index + '">Remove</button></div>').join("");
    $("#floor-table-count").textContent = floorDraft.tables.length + " tables";
  }

  function addFloorTable() {
    const zones = [...new Set(draftZones())];
    const zone = zones[0] || "Dining Room";
    let n = floorDraft.tables.length + 1;
    floorDraft.tables.push({ id: "TBL-" + Math.random().toString(36).slice(2, 8).toUpperCase(), name: "T" + n, seats: 2, zone, active: true });
    renderFloorEditor();
  }

  async function saveFloor() {
    if (!floorDraft) return;
    const zones = [...new Set(draftZones())];
    if (!zones.length) { $("#floor-error").textContent = "Add at least one floor zone."; return; }
    const tables = floorDraft.tables.map((table) => ({ ...table }));
    const names = new Set();
    for (const table of tables) {
      if (!table.name.trim()) { $("#floor-error").textContent = "Every table needs a name."; return; }
      const name = table.name.trim().toUpperCase();
      if (names.has(name)) { $("#floor-error").textContent = "Table names must be unique."; return; }
      names.add(name);
    }
    busy = true;
    try {
      await api("/api/host/layout", { method: "PATCH", body: JSON.stringify({ revision: floorDraft.revision, zones, tables }) });
      $("#floor-dialog").close();
      floorDraft = null;
      await load();
      message("Floor layout saved.");
    } catch (error) {
      $("#floor-error").textContent = error.message;
      if (/reload|another tab/i.test(error.message)) await load();
    } finally {
      busy = false;
      render();
    }
  }

  function openWalkin() {
    $("#walkin-form").reset();
    $("#walkin-quote").value = "15";
    $("#walkin-guests").value = "2";
    $("#walkin-error").textContent = "";
    $("#walkin-dialog").showModal();
    $("#walkin-name").focus();
  }

  async function saveWalkin(event) {
    event.preventDefault();
    const form = event.target;
    const input = {
      name: form.name.value.trim(),
      phone: form.phone.value.trim(),
      guests: Number(form.guests.value),
      quotedMinutes: Number(form.quotedMinutes.value),
      note: form.note.value.trim(),
    };
    busy = true;
    $("#walkin-error").textContent = "";
    try {
      await api("/api/host/waitlist", { method: "POST", body: JSON.stringify(input) });
      $("#walkin-dialog").close();
      await load();
      message(input.name + " added to the walk-in waitlist.");
    } catch (error) {
      $("#walkin-error").textContent = error.message;
    } finally {
      busy = false;
      render();
    }
  }

  async function quoteWalkin(id, revision, value) {
    const minutes = Number(value);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 180) { message("Choose a wait of 0–180 minutes."); return; }
    if (await action("/api/host/waitlist/" + encodeURIComponent(id), { revision, action: "quote", quotedMinutes: minutes })) message("Wait quote updated.");
  }

  async function removeWalkin(id, revision) {
    if (!window.confirm("Remove this walk-in from the waitlist?")) return;
    if (await action("/api/host/waitlist/" + encodeURIComponent(id), { revision, action: "remove", reason: "Removed by host from the waitlist." })) message("Walk-in removed from the waitlist.");
  }

  function bind() {
    const stand = $("#host-stand");
    if (!stand) return;
    $("#host-refresh").addEventListener("click", () => load());
    $("#host-layout-button").addEventListener("click", openFloorEditor);
    $("#host-add-walkin").addEventListener("click", openWalkin);

    $("#host-timeline").addEventListener("click", (event) => {
      const button = event.target.closest("[data-select-party]");
      if (button) selectParty(button.dataset.kind, button.dataset.id);
    });

    $("#host-parties").addEventListener("click", async (event) => {
      if (busy) return;
      const select = event.target.closest("[data-select-party]");
      if (select) { selectParty(select.dataset.kind, select.dataset.id); return; }
      const arrive = event.target.closest("[data-arrive-id]");
      if (arrive) {
        const reservation = partyById(arrive.dataset.arriveId);
        if (!reservation) return;
        if (await action("/api/requests/" + encodeURIComponent(reservation.id), { revision: reservation.revision, action: "arrive" })) {
          message(reservation.name + " marked arrived. Choose a table when they are ready.");
        }
      }
    });

    $("#host-waitlist").addEventListener("click", async (event) => {
      if (busy) return;
      const select = event.target.closest("[data-select-party]");
      if (select) { selectParty(select.dataset.kind, select.dataset.id); return; }
      const remove = event.target.closest("[data-remove-id]");
      if (remove) await removeWalkin(remove.dataset.removeId, Number(remove.dataset.revision));
    });
    $("#host-waitlist").addEventListener("change", async (event) => {
      const input = event.target.closest("[data-quote-id]");
      if (input) await quoteWalkin(input.dataset.quoteId, Number(input.dataset.revision), input.value);
    });

    $("#host-zones").addEventListener("click", async (event) => {
      if (busy) return;
      const clean = event.target.closest("[data-table-clean]");
      if (clean) {
        if (await action("/api/host/tables/" + encodeURIComponent(clean.dataset.tableClean), { dirty: false })) {
          message("Table marked clean and ready for seating.");
        }
        return;
      }
      const dirty = event.target.closest("[data-table-dirty]");
      if (dirty) {
        if (!window.confirm("Mark this table dirty and out of service until it is cleaned?")) return;
        if (await action("/api/host/tables/" + encodeURIComponent(dirty.dataset.tableDirty), { dirty: true })) message("Table marked dirty.");
        return;
      }
      const finish = event.target.closest("[data-table-finish]");
      if (finish) { await finishParty(finish.dataset.kind, finish.dataset.id, Number(finish.dataset.revision)); return; }
      const move = event.target.closest("[data-table-move]");
      if (move) {
        const party = partyByRef({ kind: move.dataset.kind, id: move.dataset.id });
        if (!party) return;
        selected = { kind: move.dataset.kind, id: move.dataset.id, mode: "move" };
        selectedTables.clear();
        message("Choose the new table(s) for " + party.name + ".");
        render();
        return;
      }
      const card = event.target.closest("[data-table-id]");
      if (card && card.dataset.status === "open" && selected) {
        const id = card.dataset.tableId;
        if (selectedTables.has(id)) selectedTables.delete(id);
        else selectedTables.add(id);
        renderSeatPanel();
        renderFloor();
        return;
      }
      if (card && card.dataset.status === "open" && !selected) message("Select a party first, then choose its table(s).");
    });

    $("#host-seat").addEventListener("click", async (event) => {
      if (event.target.closest("[data-clear-selection]")) { resetSelection(); message(""); render(); return; }
      if (event.target.closest("[data-seat-selected]")) await seatSelected();
    });

    stand.addEventListener("dragstart", (event) => {
      const card = event.target.closest("[data-drag-kind]");
      if (!card || card.getAttribute("draggable") !== "true") return;
      dragPayload = { kind: card.dataset.dragKind, id: card.dataset.dragId };
      event.dataTransfer.effectAllowed = "move";
      try { event.dataTransfer.setData("text/plain", dragPayload.kind + ":" + dragPayload.id); } catch { /* older browsers */ }
    });
    stand.addEventListener("dragend", () => { dragPayload = null; });
    $("#host-zones").addEventListener("dragover", (event) => {
      const card = event.target.closest("[data-table-id]");
      if (card && card.dataset.status === "open" && dragPayload) event.preventDefault();
    });
    $("#host-zones").addEventListener("drop", async (event) => {
      const card = event.target.closest("[data-table-id]");
      if (!card || card.dataset.status !== "open" || !dragPayload) return;
      event.preventDefault();
      const party = partyByRef(dragPayload);
      const table = tableById(card.dataset.tableId);
      if (!party || !table) return;
      if (table.seats >= party.guests) {
        selected = { kind: dragPayload.kind, id: dragPayload.id, mode: party.status === "seated" ? "move" : "seat" };
        selectedTables = new Set([table.id]);
        await seatSelected();
      } else {
        selected = { kind: dragPayload.kind, id: dragPayload.id, mode: party.status === "seated" ? "move" : "seat" };
        selectedTables = new Set([table.id]);
        message("Table " + table.name + " seats " + table.seats + ". Add another open table to seat " + party.guests + " guests.");
        render();
      }
      dragPayload = null;
    });

    $("#floor-zones").addEventListener("input", renderFloorEditor);
    $("#floor-add-table").addEventListener("click", addFloorTable);
    $("#floor-tables").addEventListener("click", (event) => {
      const remove = event.target.closest("[data-floor-remove]");
      if (!remove) return;
      floorDraft.tables.splice(Number(remove.dataset.floorRemove), 1);
      renderFloorEditor();
    });
    $("#floor-tables").addEventListener("input", (event) => {
      const row = event.target.closest("[data-floor-row]");
      const field = event.target.dataset.floorField;
      if (!row || !field) return;
      const table = floorDraft.tables[Number(row.dataset.floorRow)];
      if (!table) return;
      if (field === "active") table.active = event.target.checked;
      else if (field === "seats") table.seats = Number(event.target.value);
      else table[field] = event.target.value;
      if (field === "zone") renderFloorEditor();
    });
    $("#floor-tables").addEventListener("change", (event) => {
      if (event.target.dataset.floorField === "active") {
        const row = event.target.closest("[data-floor-row]");
        const table = floorDraft.tables[Number(row.dataset.floorRow)];
        if (table) table.active = event.target.checked;
      }
    });
    $("#floor-form").addEventListener("submit", (event) => { event.preventDefault(); saveFloor(); });
    $("#walkin-form").addEventListener("submit", saveWalkin);
    document.querySelectorAll("[data-close-floor]").forEach((button) => button.addEventListener("click", () => $("#floor-dialog").close()));
    document.querySelectorAll("[data-close-walkin]").forEach((button) => button.addEventListener("click", () => $("#walkin-dialog").close()));

    window.addEventListener("host-select", (event) => {
      selected = { kind: event.detail.kind, id: event.detail.id, mode: "seat" };
      selectedTables.clear();
      load();
    });
    window.addEventListener("service-changed", () => {
      if (!$("#host-stand").hidden) load();
    });
    window.addEventListener("service-data", (event) => {
      const hostView = event.detail && event.detail.view === "host";
      if (hostView && !snapshot) load();
    });
    setInterval(() => {
      if (!$("#host-stand").hidden && !busy && !loading && !document.hidden) load();
    }, 30000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
