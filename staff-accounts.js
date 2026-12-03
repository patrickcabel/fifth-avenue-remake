(() => {
  "use strict";
  const $ = (selector) => document.querySelector(selector);
  const list = $("#staff-accounts-list"), form = $("#staff-account-form");
  const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let busy = false, current = null, messageTimer;

  function fetchWithTimeout(url, options = {}, ms = 15000) {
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
    } catch {
      throw Error("Cannot reach the restaurant server. Check the connection and try again.");
    }
    if (response.status === 401) {
      location.replace("/login.html");
      throw Error("Sign in again.");
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Error(body.error || "Could not update staff accounts.");
    return body;
  }

  function message(text) {
    $("#staff-accounts-message").textContent = text;
    clearTimeout(messageTimer);
    if (text) messageTimer = setTimeout(() => { $("#staff-accounts-message").textContent = ""; }, 6500);
  }

  function setBusy(state) {
    form.querySelectorAll("input,select,button").forEach((el) => { el.disabled = state; });
    list.querySelectorAll("button,input").forEach((el) => { el.disabled = state; });
    if (!state) list.querySelectorAll("[data-active]").forEach((el) => {
      if (current && el.dataset.active === current.employeeId) el.disabled = true;
    });
  }

  function closeResetForms() {
    list.querySelectorAll("[data-pin-form]").forEach((item) => { item.hidden = true; item.reset(); });
  }

  function memberRow(user) {
    const self = current && user.id === current.employeeId;
    return '<div class="staff-member">' +
      '<div><strong>' + escape(user.name) + (self ? ' <span class="staff-you">You</span>' : '') + '</strong><small>Code ' + escape(user.code) + ' · ' + (user.role === "manager" ? "Manager" : "Staff") + ' · ' + (user.active ? "Active" : "Inactive") + '</small></div>' +
      '<div class="header-controls">' +
        '<button type="button" class="secondary" data-reset="' + escape(user.id) + '">Reset PIN</button>' +
        '<button type="button" class="secondary" data-active="' + escape(user.id) + '" data-name="' + escape(user.name) + '" data-next="' + (!user.active) + '"' + (self ? ' disabled title="You cannot deactivate your own account."' : '') + '>' + (user.active ? "Deactivate" : "Activate") + '</button>' +
      '</div>' +
      '<form class="staff-pin-form" data-pin-form="' + escape(user.id) + '" hidden>' +
        '<label>New 4-digit PIN for ' + escape(user.name) + '<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" minlength="4" maxlength="4" required autocomplete="new-password" placeholder="0000"></label>' +
        '<button type="submit" class="secondary">Save PIN</button>' +
        '<button type="button" class="secondary" data-cancel-pin>Cancel</button>' +
      '</form>' +
    '</div>';
  }

  async function load() {
    const users = await api("/api/staff/accounts");
    const active = users.filter((user) => user.active).length;
    $("#staff-count").textContent = users.length + " account" + (users.length === 1 ? "" : "s") + " · " + active + " active";
    list.innerHTML = users.length
      ? users.map(memberRow).join("")
      : '<p class="note">No employee codes yet. Add the first staff member using the form.</p>';
    form.elements.role.value = "staff";
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true; setBusy(true);
    try {
      await api("/api/staff/accounts", {
        method: "POST",
        body: JSON.stringify({
          name: form.elements.staffName.value.trim(),
          code: form.elements.code.value,
          pin: form.elements.pin.value,
          role: form.elements.role.value
        })
      });
      form.reset();
      await load();
      message("Staff member added.");
    } catch (error) {
      message(error.message);
    } finally {
      busy = false; setBusy(false);
    }
  });

  list.addEventListener("click", async (event) => {
    if (busy) return;
    const reset = event.target.closest("[data-reset]");
    if (reset) {
      closeResetForms();
      const panel = list.querySelector('[data-pin-form="' + reset.dataset.reset + '"]');
      if (panel) { panel.hidden = false; panel.elements.pin.focus(); }
      return;
    }
    const cancel = event.target.closest("[data-cancel-pin]");
    if (cancel) {
      const panel = cancel.closest("[data-pin-form]");
      panel.hidden = true; panel.reset();
      return;
    }
    const toggle = event.target.closest("[data-active]");
    if (!toggle) return;
    const next = toggle.dataset.next === "true";
    if (!next && !window.confirm("Deactivate " + toggle.dataset.name + "? They will be signed out immediately.")) return;
    busy = true; setBusy(true);
    try {
      await api("/api/staff/accounts/" + toggle.dataset.active, {
        method: "PATCH",
        body: JSON.stringify({ action: "active", active: next })
      });
      await load();
      message(next ? "Account activated." : "Account deactivated.");
    } catch (error) {
      message(error.message);
    } finally {
      busy = false; setBusy(false);
    }
  });

  list.addEventListener("submit", async (event) => {
    const panel = event.target.closest("[data-pin-form]");
    if (!panel) return;
    event.preventDefault();
    if (busy) return;
    const id = panel.dataset.pinForm, isSelf = current && id === current.employeeId;
    busy = true; setBusy(true);
    try {
      await api("/api/staff/accounts/" + id, {
        method: "PATCH",
        body: JSON.stringify({ action: "pin", pin: panel.elements.pin.value })
      });
      if (isSelf) {
        location.replace("/login.html");
        return;
      }
      await load();
      message("PIN updated.");
    } catch (error) {
      message(error.message);
    } finally {
      busy = false; setBusy(false);
    }
  });

  $("#team-logout").addEventListener("click", async () => {
    const button = $("#team-logout");
    button.disabled = true;
    try {
      const response = await fetchWithTimeout("/api/auth/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, 8000);
      if (!response.ok) throw Error("Could not sign out. Please try again.");
      location.replace("/login.html");
    } catch (error) {
      message(error.message);
      button.disabled = false;
    }
  });

  (async function init() {
    try {
      const state = await api("/api/auth/status");
      if (!state.authenticated) { location.replace("/login.html"); return; }
      if (state.role !== "manager") { location.replace("/dashboard.html"); return; }
      current = state;
      $("#team-identity").textContent = state.username + (state.code ? " · " + state.code : "");
      await load();
    } catch (error) {
      $("#staff-count").textContent = "Staff accounts could not be loaded.";
      message(error.message);
    }
  })();
})();
