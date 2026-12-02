/* OpenTable-style host stand: dark floor plan, waitlist, turns and seating. */
(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const esc = (value) => String(value === undefined || value === null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const TONES = ["plum", "green", "blue", "orange", "pink", "teal", "gold", "indigo"];
  const SHAPES = ["auto", "round", "hex", "square", "booth"];
  const SHAPE_LABELS = { auto: "Auto", round: "Round", hex: "Hexagon", square: "Square", booth: "Booth" };
  const OFFSETS = [0, 14, 4, 22, 8, 18, 2, 12];
  // Positions are percentages of the portrait floor canvas, read straight off
  // the hand-drawn seatmap: door at the top, kitchen bottom right, tatami room
  // down the left wall. Numbers keep the paper's order, not a generic grid.
  const FLOOR_LAYOUT = {
    // 5–8 sit in a row either side of the door.
    "TBL-5": { x: 20.5, y: 16, w: 9, h: 8.5 },
    "TBL-6": { x: 29.5, y: 16, w: 8, h: 8.5 },
    "TBL-7": { x: 53, y: 16, w: 8, h: 8.5 },
    "TBL-8": { x: 62.5, y: 16, w: 8, h: 8.5 },
    // The left column reads 4, 3, 2 down from the door, with long table 1 at
    // the bottom and the tatami room outside it against the wall.
    "TBL-4": { x: 24, y: 43, w: 14, h: 7.5 },
    "TBL-3": { x: 24, y: 52.5, w: 14, h: 7.5 },
    "TBL-2": { x: 24, y: 62, w: 14, h: 7.5 },
    "TBL-1": { x: 24, y: 77.25, w: 9, h: 19 },
    "TBL-20": { x: 8, y: 25.5, w: 10, h: 25 },
    // The centre aisle separates 9–11 from 13–15.
    "TBL-9": { x: 47, y: 40, w: 8, h: 12 },
    "TBL-10": { x: 47, y: 54, w: 8, h: 12 },
    "TBL-11": { x: 47, y: 65.75, w: 7, h: 7.5 },
    "TBL-13": { x: 62.5, y: 37, w: 7.5, h: 7.5 },
    "TBL-14": { x: 62.5, y: 46.5, w: 10, h: 7.5 },
    "TBL-15": { x: 62.5, y: 56, w: 7.5, h: 7.5 },
    "TBL-12": { x: 47, y: 75.25, w: 7.5, h: 7.5 },
    // 16-19 are the four wide booths along the right wall, 19 at the top.
    // They share one x line, with uniform spacing matching 18/19.
    "TBL-19": { x: 80, y: 35.5, w: 15, h: 7.5 },
    "TBL-18": { x: 80, y: 45, w: 15, h: 7.5 },
    "TBL-17": { x: 80, y: 54.5, w: 15, h: 7.5 },
    "TBL-16": { x: 80, y: 64, w: 15, h: 7.5 },
  };
  let snapshot = null;
  let loading = false;
  let busy = false;
  let selected = null;
  let selectedTables = new Set();
  let dragPayload = null;
  let messageTimer = null;
  let floorDraft = null;
  let timelineOpen = false;
  let serviceFilter = "all";
  let detailId = null;
  let detailReturnFocus = null;
  let floorZoom = 1;
  const collapsedRails = new Set();

  function message(text) {
    const node = $("#host-message");
    const detail = $("#host-detail-error");
    if (node) node.textContent = text || "";
    if (detail) detail.textContent = text || "";
    clearTimeout(messageTimer);
    if (text) messageTimer = setTimeout(() => {
      if (node) node.textContent = "";
      const current = $("#host-detail-error");
      if (current) current.textContent = "";
    }, 7000);
  }

  // Older iPads lack AbortSignal.timeout; keep requests bounded without it.
  function fetchWithTimeout(url, options = {}, ms = 10000) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return fetch(url, { ...options, signal: AbortSignal.timeout(ms) });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
  }

  function openDialog(node) {
    if (!node) return;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
  }

  function closeDialog(node) {
    if (!node) return;
    if (typeof node.close === "function") node.close();
    else node.removeAttribute("open");
  }

  async function api(url, options = {}) {
    let response;
    try {
      response = await fetchWithTimeout(url, { ...options, headers: { "Content-Type": "application/json" } });
    } catch (error) {
      throw Error(error && error.name === "AbortError"
        ? "The host stand is taking too long to answer. Tap refresh to try again."
        : "Cannot reach the restaurant server. Check the Wi-Fi and tap refresh.");
    }
    if (response.status === 401) { location.replace("/login.html"); throw Error("Staff sign-in required."); }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(body.error || "The host stand could not save that change.");
    return body;
  }

  function hash(value) {
    let result = 0;
    const text = String(value);
    for (let index = 0; index < text.length; index++) result = (result * 31 + text.charCodeAt(index)) | 0;
    return Math.abs(result);
  }

  function toneFor(value) {
    return TONES[hash(value) % TONES.length];
  }

  function shapeFor(table) {
    if (table.shape && table.shape !== "auto") return table.shape;
    const seats = Number(table.seats) || 2;
    if (seats >= 6) return "booth";
    if (seats <= 2) return ["round", "hex"][hash(table.id) % 2];
    return ["square", "oct", "booth"][hash(table.id) % 3];
  }

  function sizeFor(seats) {
    if (seats >= 8) return "size-xl";
    if (seats >= 5) return "size-lg";
    if (seats >= 3) return "size-md";
    return "size-sm";
  }

  function localToday() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }

  function timeText(ms) {
    if (!Number.isFinite(Number(ms))) return "";
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Edmonton", hour: "numeric", minute: "2-digit" }).format(Number(ms));
  }

  function clockTime(value) {
    if (!/^\d{2}:\d{2}$/.test(value || "")) return value || "";
    const [hour, minute] = value.split(":").map(Number);
    const suffix = hour < 12 ? "am" : "pm";
    const shown = hour % 12 || 12;
    return shown + ":" + String(minute).padStart(2, "0") + " " + suffix;
  }

  function dateText(date) {
    const parsed = new Date(date + "T12:00:00Z");
    if (!Number.isFinite(parsed.getTime())) return date;
    return new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(parsed);
  }

  function waitLabel(minutes) {
    const value = Number(minutes) || 0;
    if (value < 1) return "Now";
    if (value >= 60) {
      const hours = Math.floor(value / 60);
      const rest = value % 60;
      return hours + "h" + (rest ? " " + rest : "");
    }
    return value + "m";
  }

  function firstName(name) {
    return String(name || "").trim().split(/\s+/)[0] || "";
  }

  function partyByRef(ref) {
    if (!snapshot || !ref) return null;
    if (ref.kind === "reservation") {
      const record = snapshot.reservations.find((r) => r.id === ref.id);
      return record ? { ...record, kind: "reservation" } : null;
    }
    const entry = snapshot.waitlist.find((item) => item.id === ref.id);
    return entry ? { ...entry, kind: "waitlist" } : null;
  }

  function tableById(id) {
    return snapshot ? snapshot.tables.find((table) => table.id === id) || null : null;
  }

  function partyById(id) {
    return snapshot ? snapshot.reservations.find((r) => r.id === id) || null : null;
  }

  function waitlistById(id) {
    return snapshot ? snapshot.waitlist.find((entry) => entry.id === id) || null : null;
  }

  function turnText(party) {
    if (!party || !Number.isFinite(Number(party.minutesLeft))) return "";
    const minutes = Number(party.minutesLeft);
    if (minutes < 0) return Math.abs(minutes) + "m over";
    if (minutes === 0) return "Turn due";
    return minutes + "m left";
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
    if (selected && (!party || !["pending", "confirmed", "arrived", "seated", "waiting"].includes(party.status))) { resetSelection(); return; }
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
      // render() ran while loading was still true, which left the floor
      // marked busy and made every button untappable. Clear it once the
      // request has actually settled.
      const stand = $("#host-stand");
      if (stand) stand.classList.toggle("is-busy", busy);
    }
  }

  function renderTop() {
    if (!snapshot) return;
    const active = snapshot.reservations.filter((r) => ["confirmed", "arrived", "seated"].includes(r.status));
    const waiting = snapshot.waitlist.filter((entry) => entry.status === "waiting");
    const seatedWalkins = snapshot.waitlist.filter((entry) => entry.status === "seated");
    const guests = active.reduce((sum, r) => sum + (r.guests || 0), 0) + waiting.reduce((sum, entry) => sum + (entry.guests || 0), 0) + seatedWalkins.reduce((sum, entry) => sum + (entry.guests || 0), 0);
    const guestNode = $("#host-guest-count");
    if (guestNode) guestNode.textContent = guests;
    const dateNode = $("#host-date-label");
    if (dateNode) dateNode.textContent = (snapshot.isToday ? "Today · " : "") + dateText(snapshot.date);
    const serviceNode = $("#host-service");
    if (serviceNode) {
      const service = snapshot.service;
      if (!service.configured) serviceNode.textContent = "Service hours are not configured.";
      else if (service.closed) serviceNode.textContent = "Reservation service is closed today.";
      else serviceNode.textContent = "Service " + service.open + "–" + service.close + " · " + snapshot.durationMinutes + " min turns · MT";
    }
    const toggle = $("#host-timeline-toggle");
    if (toggle) toggle.setAttribute("aria-pressed", String(timelineOpen));
    const panel = $("#host-timeline-panel");
    if (panel) panel.hidden = !timelineOpen;
  }

  function renderTimeline() {
    const node = $("#host-timeline");
    if (!node || !snapshot) return;
    let reservations = snapshot.reservations.filter((r) => ["confirmed", "arrived", "seated"].includes(r.status));
    if (serviceFilter === "lunch") reservations = reservations.filter((r) => Number(String(r.time).slice(0, 2)) < 16);
    if (serviceFilter === "dinner") reservations = reservations.filter((r) => Number(String(r.time).slice(0, 2)) >= 16);
    if (!reservations.length) {
      node.innerHTML = '<p class="note">No reservations in this service period.</p>';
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
        return '<button type="button" class="host-slot ' + status + '" data-select-party data-kind="reservation" data-id="' + esc(r.id) + '" title="' + esc(r.name + " · " + r.guests + " guests") + '"><b>' + esc(clockTime(r.time)) + '</b><span>' + esc(r.name) + '</span><small>' + esc(r.guests) + ' guests' + (r.status === "seated" && r.assignedTables.length ? " · " + esc(r.assignedTables.join(" + ")) : "") + (r.lateMinutes ? " · " + esc(r.lateMinutes) + " min late" : "") + '</small></button>';
      }).join("");
      rows.push('<div class="host-timeline-row"><span class="host-timeline-hour">' + label + '</span><div class="host-timeline-slots">' + (blocks || '<span class="host-timeline-empty">—</span>') + "</div></div>");
    }
    node.innerHTML = rows.join("");
  }

  function waitChip(entry) {
    const isSelected = selected && selected.kind === "waitlist" && selected.id === entry.id;
    return '<button type="button" class="wait-chip tone-' + toneFor(entry.id) + (isSelected ? " selected" : "") + '" data-select-party data-kind="waitlist" data-id="' + esc(entry.id) + '" draggable="true" data-drag-kind="waitlist" data-drag-id="' + esc(entry.id) + '" title="' + esc(entry.name + " · " + entry.guests + " guests · quoted " + waitLabel(entry.quotedMinutes)) + '"><b>' + esc(waitLabel(entry.quotedMinutes)) + '</b><span>' + esc(entry.guests) + "</span></button>";
  }

  function renderWaitlist() {
    if (!snapshot) return;
    const waiting = snapshot.waitlist.filter((entry) => entry.status === "waiting");
    const guests = waiting.reduce((sum, entry) => sum + (entry.guests || 0), 0);
    const count = $("#host-waitlist-count");
    if (count) count.textContent = waiting.length ? waiting.length + " waiting · " + guests + " guests" : "No walk-ins waiting";
    const chips = $("#host-waitlist-chips");
    if (chips) chips.innerHTML = waiting.map(waitChip).join("");
    const hint = $("#host-waitlist");
    if (hint) {
      const chosen = selected && selected.kind === "waitlist" && waiting.some((entry) => entry.id === selected.id);
      hint.textContent = waiting.length ? (chosen ? "Use the bar below to quote, seat or remove this walk-in." : "Select a wait time to quote, seat or remove a walk-in.") : "Add a walk-in to start the waitlist.";
    }
  }

  function tableChips(party) {
    return (party.assignedTables || []).map((name) => '<span class="table-chip tone-' + toneFor(name) + '">' + esc(name) + "</span>").join("");
  }

  function reservationRow(r) {
    const isSelected = selected && selected.kind === "reservation" && selected.id === r.id;
    const seated = r.status === "seated";
    const tone = toneFor(r.id);
    const flags = [];
    if (r.lateMinutes) flags.push('<span class="flag late">' + esc(r.lateMinutes) + " min late</span>");
    if (r.status === "arrived" && r.waitMinutes) flags.push('<span class="flag">Waited ' + esc(r.waitMinutes) + " min</span>");
    if (r.tableCount > 1) flags.push('<span class="flag">' + esc(r.tableCount) + " tables</span>");
    const status = seated ? turnText(r) : r.status === "pending" ? "Pending" : r.status === "arrived" ? "Arrived" : "Confirmed";
    const arrive = r.status === "confirmed" ? '<button type="button" class="rail-action" data-arrive-id="' + esc(r.id) + '" aria-label="Mark ' + esc(r.name) + ' arrived" title="Mark arrived"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg></button>' : "";
    return '<article class="rail-row tone-' + tone + " status-" + esc(r.status) + (isSelected ? " selected" : "") + '" draggable="' + (r.status !== "pending") + '" data-drag-kind="reservation" data-drag-id="' + esc(r.id) + '" data-select-party data-kind="reservation" data-id="' + esc(r.id) + '" tabindex="0" role="button" aria-label="' + esc(r.name + ", " + r.guests + " guests, " + status) + '">' +
      '<span class="rail-stripe"></span>' +
      '<span class="rail-guests" title="' + esc(r.guests) + ' guests">' + esc(r.guests) + "</span>" +
      '<div class="rail-content"><div class="rail-row-top"><span class="rail-time">' + esc(clockTime(r.time)) + '</span><span class="rail-status">' + esc(status) + '</span></div><h4>' + esc(r.name) + '</h4><div class="rail-meta">' + flags.join("") + tableChips(r) + "</div></div>" +
      '<div class="rail-actions">' + arrive + "</div></article>";
  }

  function renderParties() {
    const node = $("#host-parties");
    if (!node || !snapshot) return;
    const active = snapshot.reservations.filter((r) => ["pending", "confirmed", "arrived"].includes(r.status));
    const guests = active.reduce((sum, r) => sum + (r.guests || 0), 0);
    const count = $("#host-party-count");
    if (count) count.textContent = active.length ? active.length + " booked · " + guests + " guests" : "No reservations left to seat";
    const sort = node.closest(".rail-block")?.querySelector(".rail-sort");
    if (sort) sort.hidden = !active.length;
    node.innerHTML = active.length ? active.map(reservationRow).join("") : '<p class="rail-empty">Nothing waiting to be seated.</p>';
  }

  function seatedRow(kind, party) {
    const isSelected = selected && selected.kind === kind && selected.id === party.id;
    const chips = tableChips(party);
    const when = kind === "reservation" ? clockTime(party.time) : timeText(party.createdAt);
    return '<article class="rail-row status-seated tone-' + toneFor(party.id) + (isSelected ? " selected" : "") + '" data-select-party data-kind="' + esc(kind) + '" data-id="' + esc(party.id) + '" tabindex="0" role="button" aria-label="' + esc(party.name + ", " + party.guests + " guests, seated") + '">' +
      '<span class="rail-stripe"></span>' +
      '<span class="rail-guests" title="' + esc(party.guests) + ' guests">' + esc(party.guests) + "</span>" +
      '<div class="rail-content"><div class="rail-row-top"><span class="rail-time">' + esc(when) + " · " + esc(turnText(party)) + '</span><span class="rail-status">Seated</span></div><h4>' + esc(party.name) + '</h4><div class="rail-meta">' + (kind === "waitlist" ? '<span class="flag">Walk-in</span>' : "") + chips + "</div></div>" +
      '<div class="rail-actions"><button type="button" class="rail-action" data-table-finish data-kind="' + esc(kind) + '" data-id="' + esc(party.id) + '" data-revision="' + esc(party.revision) + '" aria-label="Finish ' + esc(party.name) + ' visit" title="Finish visit"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l4 4 10-10"/></svg></button></div></article>';
  }

  function renderSeated() {
    const node = $("#host-seated");
    if (!node || !snapshot) return;
    const reservations = snapshot.reservations.filter((r) => r.status === "seated").sort((a, b) => (a.seatedAt || 0) - (b.seatedAt || 0));
    const walkins = snapshot.waitlist.filter((entry) => entry.status === "seated").sort((a, b) => (a.seatedAt || 0) - (b.seatedAt || 0));
    const rows = reservations.map((r) => seatedRow("reservation", r)).concat(walkins.map((entry) => seatedRow("waitlist", entry)));
    const guests = reservations.concat(walkins).reduce((sum, party) => sum + (party.guests || 0), 0);
    const count = $("#host-seated-count");
    if (count) count.textContent = rows.length ? rows.length + (rows.length === 1 ? " party · " : " parties · ") + guests + " guests" : "No one seated yet";
    node.innerHTML = rows.length ? rows.join("") : '<p class="rail-empty">No one seated yet.</p>';
  }

  function tableCard(table, index, position = null) {
    const party = table.party;
    const seated = table.status === "seated" && party;
    const shape = shapeFor(table);
    const size = sizeFor(table.seats);
    const selectedClass = selectedTables.has(table.id) ? " selected" : "";
    // Colour every table by its spot on the floor, like a reservation book,
    // then let status shading (open/dirty/off) sit on top.
    const zoneTone = " tone-" + toneFor(table.zone + table.name);
    const offset = OFFSETS[index % OFFSETS.length];
    const seats = '<span class="table-seats" title="' + esc(table.seats) + ' seats"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.5" r="3"/><path d="M6.5 21c.4-4 2.7-6.2 5.5-6.2s5.1 2.2 5.5 6.2"/></svg>' + esc(table.seats) + "</span>";
    const guestBadge = seated ? '<span class="table-guests" title="' + esc(party.guests) + ' guests">' + esc(party.guests) + "</span>" : "";
    const noteDot = seated && party.note ? '<span class="table-note" title="Guest note">' + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 15l6-6a3 3 0 014 4l-7 7a4.5 4.5 0 01-6.5-6.5l7-7"/></svg>' + "</span>" : "";
    // A party can span several tables. Name the whole group on every tile so
    // hosts can see at a glance that 4 and 5 belong to the same visit.
    const groupNames = seated && Array.isArray(party.tableIds) && party.tableIds.length > 1
      ? party.tableIds.map((id) => tableById(id)?.name || id)
      : [];
    const combined = groupNames.length > 1;
    const groupLabel = combined ? groupNames.join(" + ") : "";
    const timer = combined
      ? '<span class="table-group-tag">' + esc(groupLabel) + "</span> " + esc(turnText(party))
      : esc(turnText(party));
    const content = seated
      ? seats + guestBadge + noteDot + '<strong class="table-name">' + esc(table.name) + '</strong><span class="table-party">' + esc(firstName(party.name)) + '</span><span class="table-timer ' + turnClass(party) + '">' + timer + "</span>"
      : seats + '<strong class="table-name">' + esc(table.name) + '</strong><span class="table-meta">' + esc(table.status === "dirty" ? "Dirty" : table.status === "inactive" ? "Off" : "Open") + "</span>";
    const label = seated
      ? table.name + ", " + table.seats + " seats, " + party.name + (combined ? " seated across tables " + groupLabel : " seated")
      : table.name + ", " + table.seats + " seats, " + table.status;
    const roomClass = position && table.id === "TBL-20" ? " tatami-tile" : "";
    const style = position
      ? "--x:" + position.x + "%;--y:" + position.y + "%;--w:" + position.w + "%;--h:" + position.h + "%"
      : "--offset:" + offset + "px";
    return '<div class="table-wrap' + (position ? " floor-table" : "") + '" style="' + style + '"><article class="host-table ' + shape + " " + size + zoneTone + roomClass + " status-" + esc(table.status) + (combined ? " combined" : "") + selectedClass + '" data-table-id="' + esc(table.id) + '" data-status="' + esc(table.status) + '" tabindex="0" aria-label="' + esc(label) + '">' + content + "</article></div>";
  }

  function floorPosition(table) {
    return FLOOR_LAYOUT[table.id] || null;
  }

  function zoneSections(tables) {
    if (!tables.length) return "";
    return snapshot.zones.map((zone) => {
      const zoneTables = tables.filter((table) => table.zone === zone);
      if (!zoneTables.length) return "";
      const open = zoneTables.filter((table) => table.status === "open").length;
      return '<section class="host-zone" aria-label="' + esc(zone) + '"><div class="zone-head"><span class="zone-name">' + esc(zone) + '</span><span class="zone-meta">' + esc(open) + " open · " + esc(zoneTables.length) + ' tables</span></div><div class="host-tables">' + zoneTables.map(tableCard).join("") + "</div></section>";
    }).join("");
  }

  function renderPaperFloor(tables) {
    const open = tables.filter((table) => table.status === "open").length;
    const groups = new Map();
    for (const table of tables) {
      if (table.status !== "seated" || !table.party) continue;
      const ids = table.party.tableIds || [];
      if (ids.length < 2) continue;
      const key = table.party.kind + ":" + table.party.id;
      if (!groups.has(key)) groups.set(key, ids);
    }
    const links = [];
    for (const ids of groups.values()) {
      const points = ids.map((id) => FLOOR_LAYOUT[id]).filter(Boolean);
      for (let index = 1; index < points.length; index += 1) {
        links.push('<line x1="' + points[index - 1].x + '" y1="' + points[index - 1].y + '" x2="' + points[index].x + '" y2="' + points[index].y + '" vector-effect="non-scaling-stroke" />');
      }
    }
    const linkLayer = links.length
      ? '<svg class="floor-links" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' + links.join("") + "</svg>"
      : "";
    return '<div class="floor-paper" role="group" aria-label="Fifth Avenue floor plan. Door at the top, kitchen at the bottom right, tatami room on the left.">' +
      '<div class="floor-paper-title">Main floor</div>' +
      '<div class="floor-paper-hint">' + esc(open) + " open · " + esc(tables.length) + ' tables</div>' +
      '<div class="floor-door" aria-hidden="true">Door</div>' +
      '<div class="floor-kitchen" aria-hidden="true">Kitchen</div>' +
      '<div class="floor-divider" aria-hidden="true"></div>' +
      linkLayer +
      tables.map((table, index) => tableCard(table, index, floorPosition(table))).join("") +
      "</div>";
  }

  function renderFloor() {
    const node = $("#host-zones");
    if (!node || !snapshot) return;
    if (!snapshot.tables.length) {
      node.innerHTML = '<p class="note">No tables configured. Use the floor editor to add the first table.</p>';
      return;
    }
    const positioned = snapshot.tables.filter((table) => floorPosition(table));
    const extras = snapshot.tables.filter((table) => !floorPosition(table));
    if (positioned.length >= 8) {
      node.innerHTML = renderPaperFloor(positioned) + (extras.length ? zoneSections(extras) : "");
      return;
    }
    node.innerHTML = zoneSections(snapshot.tables) || '<p class="note">No tables configured. Use the floor editor to add the first table.</p>';
  }

  function tableSelectionChips() {
    if (!selectedTables.size) return '<span class="seat-hint">No tables selected</span>';
    return [...selectedTables].map((id) => {
      const table = tableById(id);
      if (!table) return "";
      return '<button type="button" class="seat-chip tone-' + toneFor(table.id) + '" data-remove-table="' + esc(id) + '" title="Remove ' + esc(table.name) + '">' + esc(table.name) + " · " + esc(table.seats) + ' <span aria-hidden="true">×</span></button>';
    }).join("");
  }

  function renderSeatPanel() {
    const node = $("#host-seat");
    if (!node) return;
    const party = selectedParty();
    const stand = $("#host-stand");
    node.classList.toggle("is-empty", !party);
    if (stand) stand.classList.toggle("has-dock", Boolean(party));
    const syncDockHeight = () => {
      if (!stand) return;
      if (!party) { stand.style.removeProperty("--hs-dock-h"); return; }
      const height = node.offsetHeight;
      if (height) stand.style.setProperty("--hs-dock-h", height + "px");
    };
    const note = $("#host-rail-selected");
    if (note) {
      if (party) {
        const detail = party.kind === "waitlist" ? "Walk-in · " + party.guests + " guests" : clockTime(party.time) + " · " + party.guests + " guests";
        note.innerHTML = "<strong>" + esc(party.name) + "</strong>" + esc(detail);
      } else {
        const s = snapshot.summary;
        note.textContent = "Select a party · " + s.openTables + " open";
      }
    }
    if (!party) {
      const s = snapshot.summary;
      node.innerHTML = '<div class="seat-empty"><span class="seat-empty-mark" aria-hidden="true">⌖</span><div><strong>Seat a party</strong><p>Select a reservation or waitlist chip, then tap open tables. Drag a party onto a table to seat them faster.</p></div><span class="seat-empty-summary">' + esc(s.openTables) + " open · " + esc(s.seatedParties) + " seated · " + esc(s.dirtyTables) + " dirty</span></div>";
      requestAnimationFrame(syncDockHeight);
      return;
    }
    const seats = selectedSeats();
    const waiting = party.kind === "waitlist" && party.status === "waiting";
    const seated = party.status === "seated";
    const pending = party.status === "pending";
    const ready = selectedTables.size > 0 && seats >= party.guests && !pending;
    const meta = party.kind === "waitlist" ? "Walk-in · " + party.phone + " · waited " + (party.waitedMinutes || 0) + " min" : clockTime(party.time) + " · " + party.phone + " · " + (party.status === "arrived" ? "Arrived" : party.status === "pending" ? "Pending confirmation" : "Reservation");
    const capacity = pending
      ? "Confirm this request on the service desk before seating."
      : ready
        ? "Capacity fits this party."
        : seats
          ? "Add " + Math.max(0, party.guests - seats) + " more seats or choose a larger table."
          : "Choose open table(s) on the floor.";
    const quote = waiting ? '<label class="seat-quote">Quote <input type="number" min="0" max="180" step="5" value="' + esc(party.quotedMinutes) + '" data-quote-id="' + esc(party.id) + '" data-revision="' + esc(party.revision) + '"> min</label>' : "";
    const controls = [
      '<button type="button" class="seat-btn" data-clear-selection>Clear</button>',
      waiting ? '<button type="button" class="seat-btn danger" data-remove-selected>Remove</button>' : "",
      seated ? '<button type="button" class="seat-btn danger" data-finish-selected>Finish</button>' : "",
      '<button type="button" class="seat-btn primary" data-seat-selected' + (ready ? "" : " disabled") + ">" + (seated ? "Move party" : "Seat party") + "</button>",
    ].join("");
    node.innerHTML = '<div class="seat-party"><span class="seat-avatar tone-' + toneFor(party.id) + '">' + esc(party.guests) + '</span><div class="seat-party-info"><strong>' + esc(party.name) + "</strong><span>" + esc(meta) + "</span></div></div>" +
      '<div class="seat-selection"><div class="seat-chips">' + tableSelectionChips() + '</div><p class="seat-capacity ' + (ready ? "ok" : seats ? "short" : "") + '">' + esc(capacity) + "</p></div>" +
      quote + '<div class="seat-controls">' + controls + "</div>";
    requestAnimationFrame(syncDockHeight);
  }

  function tableStatusLabel(table) {
    if (table.status === "seated") return "Seated";
    if (table.status === "dirty") return "Needs cleaning";
    if (table.status === "inactive") return "Out of service";
    return "Open";
  }

  function closeTableDetail() {
    detailId = null;
    renderTableDetail();
  }

  function renderTableDetail() {
    const panel = $("#host-table-detail");
    const body = $("#host-detail-body");
    if (!panel || !body) return;
    const wasHidden = panel.hidden;
    const table = detailId && snapshot ? tableById(detailId) : null;
    if (!table) {
      detailId = null;
      panel.hidden = true;
      body.innerHTML = "";
      if (!wasHidden && detailReturnFocus) {
        const target = document.querySelector('[data-table-id="' + detailReturnFocus + '"]');
        detailReturnFocus = null;
        if (target) {
          try { target.focus({ preventScroll: true }); } catch { target.focus(); }
        }
      }
      return;
    }
    panel.hidden = false;
    if (wasHidden) {
      const close = panel.querySelector(".host-detail-close");
      if (close) setTimeout(() => {
        try { close.focus({ preventScroll: true }); } catch { close.focus(); }
      }, 0);
    }
    const seated = table.status === "seated" && table.party;
    const party = partyByRef(selected);
    const rows = [];
    if (seated) {
      rows.push('<button type="button" class="seat-btn" data-detail-move>Move party</button>');
      rows.push('<button type="button" class="seat-btn danger" data-detail-finish>Finish visit</button>');
    } else if (table.status === "open") {
      if (party) {
        if (party.status === "pending") {
          rows.push('<span class="detail-note">Confirm this request on the service desk before seating.</span>');
        } else {
          const chosen = selectedTables.has(table.id);
          const seats = selectedSeats() + (chosen ? 0 : table.seats);
          const ready = seats >= party.guests;
          rows.push('<button type="button" class="seat-btn" data-detail-toggle>' + (chosen ? "Remove table" : "Add table") + "</button>");
          rows.push('<button type="button" class="seat-btn primary" data-detail-seat' + (ready ? "" : " disabled") + ">" + (party.status === "seated" ? "Move here" : "Seat " + esc(firstName(party.name)) + " here") + "</button>");
          rows.push('<p class="detail-capacity' + (ready ? " ok" : " short") + '">' + (ready ? "Selected tables seat " + seats + " guests." : "Selected tables cover " + seats + " of " + party.guests + " guests. Add another table.") + "</p>");
        }
      } else {
        rows.push('<span class="detail-note">Select a party in the rail, then tap this table to seat them.</span>');
      }
      rows.push('<button type="button" class="seat-btn danger" data-detail-dirty>Mark dirty</button>');
    } else if (table.status === "dirty") {
      rows.push('<button type="button" class="seat-btn primary" data-detail-clean>Mark clean</button>');
    } else {
      rows.push('<span class="detail-note">This table is out of service. Turn it back on in the floor editor.</span>');
    }
    const partyInfo = seated
      ? '<div class="host-detail-party"><span class="seat-avatar tone-' + toneFor(table.party.id) + '">' + esc(table.party.guests) + '</span><div><strong>' + esc(table.party.name) + '</strong><span>' + esc(table.party.kind === "waitlist" ? "Walk-in" : "Reservation") + " · " + esc(table.party.guests) + " guests</span></div></div>"
      : "";
    const groupTables = seated ? table.party.assignedTables || [] : [];
    const groupMeta = groupTables.length > 1 ? "<span>Tables " + esc(groupTables.join(" + ")) + "</span>" : "";
    body.innerHTML = '<div class="host-detail-head"><div><p class="host-detail-eyebrow">' + esc(table.zone) + '</p><h3 id="host-detail-title">Table ' + esc(table.name) + "</h3></div>" +
      '<span class="host-detail-status status-' + esc(table.status) + '">' + esc(tableStatusLabel(table)) + "</span></div>" +
      '<div class="host-detail-meta"><span>' + esc(table.seats) + " seats</span>" + (seated ? "<span>" + esc(turnText(table.party)) + "</span>" + groupMeta : "") + "</div>" +
      partyInfo + '<p id="host-detail-error" class="detail-note detail-error" role="status"></p><div class="host-detail-actions">' + rows.join("") + "</div>";
  }

  function render() {
    const rail = document.querySelector(".host-rail");
    const stage = document.querySelector(".host-stage");
    const railTop = rail ? rail.scrollTop : 0;
    const stageTop = stage ? stage.scrollTop : 0;
    const pageTop = window.scrollY;
    const focusKey = focusKeyFor(document.activeElement);
    renderTop();
    renderTimeline();
    renderWaitlist();
    renderParties();
    renderSeated();
    renderFloor();
    renderSeatPanel();
    renderTableDetail();
    applyZoom();
    if (rail) rail.scrollTop = railTop;
    if (stage) stage.scrollTop = stageTop;
    if (window.scrollY !== pageTop) window.scrollTo(0, pageTop);
    restoreFocus(focusKey);
    syncBusy();
  }

  function syncBusy() {
    const stand = $("#host-stand");
    if (!stand) return;
    stand.classList.toggle("is-busy", busy || loading);
    stand.setAttribute("aria-busy", busy || loading ? "true" : "false");
  }

  // A full re-render replaces every node, so remember where the host was
  // working and put them back there instead of jumping to the top.
  function focusKeyFor(node) {
    if (!node || !node.closest || !node.closest("#host-stand")) return null;
    const table = node.closest("[data-table-id]");
    if (table) return { table: table.dataset.tableId };
    const party = node.closest("[data-select-party]");
    if (party) return { kind: party.dataset.kind, id: party.dataset.id };
    if (node.id) return { id: node.id };
    return null;
  }

  function restoreFocus(key) {
    if (!key) return;
    let node = null;
    if (key.table) node = document.querySelector('[data-table-id="' + key.table + '"]');
    else if (key.kind) node = document.querySelector('[data-select-party][data-kind="' + key.kind + '"][data-id="' + key.id + '"]');
    else if (key.id) node = document.getElementById(key.id);
    if (node && typeof node.focus === "function") {
      try { node.focus({ preventScroll: true }); } catch { node.focus(); }
    }
  }

  function applyZoom() {
    const zones = $("#host-zones");
    if (zones) zones.style.zoom = floorZoom;
    const label = $("#host-zoom-level");
    if (label) label.textContent = Math.round(floorZoom * 100) + "%";
  }

  function setZoom(next) {
    floorZoom = Math.min(1.6, Math.max(0.6, Math.round(next * 10) / 10));
    applyZoom();
  }

  async function action(url, body) {
    if (busy) return false;
    busy = true;
    syncBusy();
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
      syncBusy();
    }
  }

  function selectParty(kind, id) {
    const ref = { kind, id };
    const party = partyByRef(ref);
    if (!party) return;
    if (selected && selected.kind === kind && selected.id === id) { resetSelection(); message(""); render(); return; }
    selected = { kind, id, mode: party.status === "seated" ? "move" : "seat" };
    selectedTables.clear();
    if (party.status === "pending") message("This request still needs confirmation on the service desk.");
    else if (party.status === "seated") message("Choose new table(s) to move " + party.name + ", or finish the visit from the bar.");
    else message("Choose table(s) for " + party.name + ".");
    render();
  }

  async function seatSelected() {
    const party = selectedParty();
    if (!party || !selectedTables.size) return;
    if (party.status === "pending") { message("Confirm this request on the service desk before seating."); return; }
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
    if (!saved) return;
    if (selected && selected.kind === kind && selected.id === id) resetSelection();
    message(party.name + "’s visit is complete. Tables marked for cleaning.");
    render();
  }

  async function quoteWalkin(id, revision, value) {
    const minutes = Number(value);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 180) { message("Choose a wait of 0–180 minutes."); return; }
    if (await action("/api/host/waitlist/" + encodeURIComponent(id), { revision, action: "quote", quotedMinutes: minutes })) message("Wait quote updated.");
  }

  async function removeWalkin(id, revision) {
    if (!window.confirm("Remove this walk-in from the waitlist?")) return;
    if (await action("/api/host/waitlist/" + encodeURIComponent(id), { revision, action: "remove", reason: "Removed by host from the waitlist." })) {
      if (selected && selected.kind === "waitlist" && selected.id === id) resetSelection();
      message("Walk-in removed from the waitlist.");
      render();
    }
  }

  function openFloorEditor() {
    if (!snapshot) return;
    floorDraft = {
      revision: snapshot.floorRevision,
      zones: [...snapshot.zones],
      tables: snapshot.tables.map((table) => ({ id: table.id, name: table.name, seats: table.seats, zone: table.zone, shape: table.shape || "auto", active: table.active })),
    };
    const zonesInput = $("#floor-zones");
    zonesInput.value = floorDraft.zones.join(", ");
    $("#floor-error").textContent = "";
    renderFloorEditor();
    openDialog($("#floor-dialog"));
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
      '<label>Shape<select data-floor-field="shape">' + SHAPES.map((shape) => '<option value="' + shape + '"' + (shape === (table.shape || "auto") ? " selected" : "") + ">" + SHAPE_LABELS[shape] + "</option>").join("") + "</select></label>" +
      '<label>Zone<select data-floor-field="zone">' + zones.map((zone) => '<option value="' + esc(zone) + '"' + (zone === table.zone ? " selected" : "") + ">" + esc(zone) + "</option>").join("") + "</select></label>" +
      '<label class="floor-active"><input data-floor-field="active" type="checkbox"' + (table.active ? " checked" : "") + "> In service</label>" +
      '<button type="button" class="secondary floor-remove" data-floor-remove="' + index + '">Remove</button></div>').join("");
    $("#floor-table-count").textContent = floorDraft.tables.length + " tables";
  }

  function addFloorTable() {
    const zones = [...new Set(draftZones())];
    const zone = zones[0] || "Dining Room";
    const number = floorDraft.tables.length + 1;
    floorDraft.tables.push({ id: "TBL-" + Math.random().toString(36).slice(2, 8).toUpperCase(), name: "T" + number, seats: 2, zone, shape: "auto", active: true });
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
      closeDialog($("#floor-dialog"));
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
    openDialog($("#walkin-dialog"));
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
      closeDialog($("#walkin-dialog"));
      await load();
      message(input.name + " added to the walk-in waitlist.");
    } catch (error) {
      $("#walkin-error").textContent = error.message;
    } finally {
      busy = false;
      render();
    }
  }

  async function handleStandClick(event) {
    const target = event.target;
    if (target.closest("#host-exit")) { const all = document.querySelector('[data-view="all"]'); if (all) all.click(); return; }
    if (target.closest("#host-refresh") || target.closest("#host-rail-refresh")) { await load(); return; }
    if (target.closest("#host-layout-button")) { openFloorEditor(); return; }
    if (target.closest("#host-add-walkin") || target.closest("#host-rail-add")) { openWalkin(); return; }
    if (target.closest("#host-timeline-toggle")) { timelineOpen = !timelineOpen; renderTop(); renderTimeline(); return; }
    if (target.closest("[data-close-timeline]")) { timelineOpen = false; renderTop(); return; }
    if (target.closest("[data-zoom-in]")) { setZoom(floorZoom + 0.1); return; }
    if (target.closest("[data-zoom-out]")) { setZoom(floorZoom - 0.1); return; }
    if (target.closest("[data-zoom-reset]")) { setZoom(1); return; }
    if (target.closest("[data-close-detail]")) { closeTableDetail(); return; }
    if (busy) return;

    const railHead = target.closest(".rail-head");
    if (railHead && !target.closest("button") && !target.closest("input")) {
      const section = railHead.closest("[data-rail-section]");
      if (section && section.dataset.railSection) {
        const key = section.dataset.railSection;
        if (collapsedRails.has(key)) collapsedRails.delete(key); else collapsedRails.add(key);
        section.classList.toggle("collapsed", collapsedRails.has(key));
        return;
      }
    }

    if (target.closest("[data-detail-dirty]")) {
      if (!detailId) return;
      const name = tableById(detailId)?.name || "this table";
      if (!window.confirm("Mark " + name + " dirty and out of service until it is cleaned?")) return;
      if (await action("/api/host/tables/" + encodeURIComponent(detailId), { dirty: true })) {
        message("Table marked dirty.");
        closeTableDetail();
      }
      return;
    }
    if (target.closest("[data-detail-clean]")) {
      if (!detailId) return;
      if (await action("/api/host/tables/" + encodeURIComponent(detailId), { dirty: false })) {
        message("Table marked clean and ready for seating.");
        closeTableDetail();
      }
      return;
    }
    if (target.closest("[data-detail-toggle]")) {
      if (!detailId) return;
      if (selectedTables.has(detailId)) selectedTables.delete(detailId); else selectedTables.add(detailId);
      renderSeatPanel();
      renderFloor();
      renderTableDetail();
      return;
    }
    if (target.closest("[data-detail-seat]")) {
      if (!detailId) return;
      if (!selectedTables.has(detailId)) selectedTables.add(detailId);
      await seatSelected();
      if (!selected) closeTableDetail();
      return;
    }
    if (target.closest("[data-detail-move]")) {
      const table = tableById(detailId);
      if (table && table.party) {
        const name = table.party.name;
        detailId = null;
        selected = { kind: table.party.kind, id: table.party.id, mode: "move" };
        selectedTables.clear();
        message("Choose new table(s) to move " + name + ", or tap Clear to cancel.");
        render();
      }
      return;
    }
    if (target.closest("[data-detail-finish]")) {
      const table = tableById(detailId);
      if (!table || !table.party) return;
      const record = table.party.kind === "reservation" ? partyById(table.party.id) : waitlistById(table.party.id);
      if (!record) return;
      await finishParty(table.party.kind, record.id, record.revision);
      return;
    }

    const arrive = target.closest("[data-arrive-id]");
    if (arrive) {
      const reservation = partyById(arrive.dataset.arriveId);
      if (reservation && await action("/api/requests/" + encodeURIComponent(reservation.id), { revision: reservation.revision, action: "arrive" })) {
        message(reservation.name + " marked arrived. Choose a table when they are ready.");
      }
      return;
    }
    const finish = target.closest("[data-table-finish]");
    if (finish) { await finishParty(finish.dataset.kind, finish.dataset.id, Number(finish.dataset.revision)); return; }
    const clean = target.closest("[data-table-clean]");
    if (clean) {
      if (await action("/api/host/tables/" + encodeURIComponent(clean.dataset.tableClean), { dirty: false })) message("Table marked clean and ready for seating.");
      return;
    }
    const dirty = target.closest("[data-table-dirty]");
    if (dirty) {
      if (!window.confirm("Mark this table dirty and out of service until it is cleaned?")) return;
      if (await action("/api/host/tables/" + encodeURIComponent(dirty.dataset.tableDirty), { dirty: true })) message("Table marked dirty.");
      return;
    }
    const removeTable = target.closest("[data-remove-table]");
    if (removeTable) { selectedTables.delete(removeTable.dataset.removeTable); renderSeatPanel(); renderFloor(); return; }
    if (target.closest("[data-clear-selection]")) { resetSelection(); message(""); render(); return; }
    const removeSelected = target.closest("[data-remove-selected]");
    if (removeSelected) {
      const party = selectedParty();
      if (party && party.kind === "waitlist") await removeWalkin(party.id, party.revision);
      return;
    }
    const finishSelected = target.closest("[data-finish-selected]");
    if (finishSelected) {
      const party = selectedParty();
      if (party && party.status === "seated") await finishParty(party.kind, party.id, party.revision);
      return;
    }
    if (target.closest("[data-seat-selected]")) { await seatSelected(); return; }

    const select = target.closest("[data-select-party]");
    if (select) { selectParty(select.dataset.kind, select.dataset.id); return; }

    const table = target.closest("[data-table-id]");
    if (table) {
      const record = tableById(table.dataset.tableId);
      if (!record) return;
      const party = selectedParty();
      // While a party is selected, tapping an open table grows the party's
      // table selection instead of interrupting the host with the detail sheet.
      if (party && party.status !== "pending" && record.status === "open") {
        if (selectedTables.has(record.id)) selectedTables.delete(record.id);
        else selectedTables.add(record.id);
        message("");
        renderSeatPanel();
        renderFloor();
        return;
      }
      detailId = record.id;
      detailReturnFocus = record.id;
      render();
    }
  }

  function bind() {
    const stand = $("#host-stand");
    if (!stand) return;

    stand.addEventListener("click", handleStandClick);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && detailId) closeTableDetail();
    });
    stand.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const row = event.target.closest("[data-select-party]");
      const table = event.target.closest("[data-table-id]");
      if (row && event.target === row) { event.preventDefault(); row.click(); }
      else if (table && event.target === table) { event.preventDefault(); table.click(); }
    });

    stand.addEventListener("dragstart", (event) => {
      const card = event.target.closest("[data-drag-kind]");
      if (!card || card.getAttribute("draggable") !== "true") return;
      dragPayload = { kind: card.dataset.dragKind, id: card.dataset.dragId };
      event.dataTransfer.effectAllowed = "move";
      try { event.dataTransfer.setData("text/plain", dragPayload.kind + ":" + dragPayload.id); } catch { /* older browsers */ }
    });
    stand.addEventListener("dragend", () => {
      dragPayload = null;
      document.querySelectorAll(".host-table.drop-target").forEach((node) => node.classList.remove("drop-target"));
    });
    const zones = $("#host-zones");
    zones.addEventListener("dragover", (event) => {
      const card = event.target.closest('[data-table-id][data-status="open"]');
      if (!card || !dragPayload) return;
      event.preventDefault();
      document.querySelectorAll(".host-table.drop-target").forEach((node) => { if (node !== card) node.classList.remove("drop-target"); });
      card.classList.add("drop-target");
    });
    zones.addEventListener("dragleave", (event) => {
      const card = event.target.closest('[data-table-id][data-status="open"]');
      if (card) card.classList.remove("drop-target");
    });
    zones.addEventListener("drop", async (event) => {
      const card = event.target.closest('[data-table-id][data-status="open"]');
      if (!card || !dragPayload) return;
      event.preventDefault();
      document.querySelectorAll(".host-table.drop-target").forEach((node) => node.classList.remove("drop-target"));
      const party = partyByRef(dragPayload);
      const table = tableById(card.dataset.tableId);
      if (!party || !table) return;
      selected = { kind: dragPayload.kind, id: dragPayload.id, mode: party.status === "seated" ? "move" : "seat" };
      selectedTables = new Set([table.id]);
      if (table.seats >= party.guests) await seatSelected();
      else {
        message("Table " + table.name + " seats " + table.seats + ". Add another open table to seat " + party.guests + " guests.");
        render();
      }
      dragPayload = null;
    });

    $("#host-service-filter").addEventListener("change", (event) => {
      serviceFilter = event.target.value;
      renderTimeline();
    });
    $("#host-seat").addEventListener("change", async (event) => {
      const input = event.target.closest("[data-quote-id]");
      if (input) await quoteWalkin(input.dataset.quoteId, Number(input.dataset.revision), input.value);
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
      if (!$("#host-stand").hidden && !busy && !selected && !detailId) load();
    });
    window.addEventListener("service-data", (event) => {
      const hostView = event.detail && event.detail.view === "host";
      if (!hostView && detailId) closeTableDetail();
      if (hostView && !snapshot) load();
    });
    window.addEventListener("resize", () => {
      if (!$("#host-stand").hidden) renderSeatPanel();
    });
    setInterval(() => {
      if (!$("#host-stand").hidden && !busy && !loading && !document.hidden && !selected && !detailId) load();
    }, 30000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
