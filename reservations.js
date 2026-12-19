const reservationForm = document.querySelector("#reservation-form");

if (reservationForm) {
  const card = document.querySelector("#reservation-form-card");
  const heading = document.querySelector("#reservation-form-heading");
  const dateInput = reservationForm.querySelector("#res-date");
  const guestsInput = reservationForm.querySelector("#res-guests");
  const timeInput = reservationForm.querySelector("#res-time");
  const slotGrid = reservationForm.querySelector("#slot-grid");
  const slotStatus = reservationForm.querySelector("#slot-status");
  const errorBox = reservationForm.querySelector("#reservation-error");
  const submitButton = reservationForm.querySelector('button[type="submit"]');
  const successPanel = document.querySelector("#reservation-success");
  const phone = "(825) 205-9668";
  const apiBase = String(window.FIFTH_AVENUE_API || "").replace(/\/+$/, "");

  const calgaryToday = () =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Edmonton",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

  const formatTime = (value) => {
    const [hour, minute] = value.split(":").map(Number);
    const suffix = hour < 12 ? "am" : "pm";
    return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${suffix}`;
  };

  const formatDate = (value) =>
    new Date(value + "T12:00:00Z").toLocaleDateString("en-CA", {
      timeZone: "UTC",
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });

  let selectedTime = "";
  let loadToken = 0;
  let submitting = false;

  const setError = (message) => {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  };

  const clearSlots = () => {
    selectedTime = "";
    timeInput.value = "";
    slotGrid.replaceChildren();
  };

  const selectTime = (time) => {
    selectedTime = time;
    timeInput.value = time;
    [...slotGrid.children].forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.time === time));
    });
    setError("");
    slotStatus.textContent = `Selected ${formatTime(time)}.`;
  };

  const renderSlots = (slots) => {
    slots.forEach((slot) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "slot";
      button.dataset.time = slot.time;
      button.textContent = formatTime(slot.time);
      button.disabled = !slot.available;
      button.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-label", slot.available ? formatTime(slot.time) : `${formatTime(slot.time)} — at capacity, please call`);
      if (!slot.available) button.title = "At capacity — please call us.";
      button.addEventListener("click", () => selectTime(slot.time));
      slotGrid.appendChild(button);
    });
  };

  const loadSlots = async () => {
    clearSlots();
    const date = dateInput.value;
    if (!date) {
      slotStatus.textContent = "Choose a date to see available times.";
      return;
    }
    const token = ++loadToken;
    slotStatus.textContent = "Checking available times…";
    try {
      const response = await fetch(`${apiBase}/api/reservation-availability?date=${encodeURIComponent(date)}`, {
        headers: { Accept: "application/json" },
      });
      const data = await response.json();
      if (token !== loadToken) return;
      if (!response.ok) throw new Error(data.error || "Available times could not load.");
      if (data.closed || !data.slots.length) {
        slotStatus.textContent = data.message || `No times remain for this date. Please call ${phone}.`;
        return;
      }
      renderSlots(data.slots);
      const anyOpen = data.slots.some((slot) => slot.available);
      slotStatus.textContent = anyOpen
        ? "Select a time."
        : data.message || `No times remain for this date. Please call ${phone}.`;
    } catch (error) {
      if (token !== loadToken) return;
      // A network failure arrives as "Failed to fetch"/"Load failed". Never show
      // that raw text to a guest; point them to the phone instead.
      slotStatus.textContent = `Available times could not load right now. Please call ${phone} and we will find you a table.`;
    }
  };

  dateInput.min = calgaryToday();
  dateInput.value = calgaryToday();
  loadSlots();

  const bigNote = reservationForm.querySelector("#res-big-note");
  const updateBigNote = () => {
    bigNote.hidden = Number(guestsInput.value) < 12;
  };
  guestsInput.addEventListener("change", updateBigNote);
  updateBigNote();

  dateInput.addEventListener("change", () => {
    setError("");
    loadSlots();
  });

  reservationForm.addEventListener("input", () => setError(""));

  reservationForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting) return;

    const name = reservationForm.elements.name.value.trim();
    const phoneInput = reservationForm.elements.phone.value.trim();
    const email = reservationForm.elements.email.value.trim();
    const guests = Number(guestsInput.value);

    if (!name) return setError("Please enter your name.");
    if (!/^[+\d ()-]{7,25}$/.test(phoneInput)) return setError("Please enter a valid phone number.");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return setError("Enter a valid email address or leave it blank.");
    }
    if (!dateInput.value) return setError("Choose a date for your reservation.");
    if (!selectedTime) return setError("Choose an available time.");

    const requestKey =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `web_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;

    submitting = true;
    const label = submitButton.textContent;
    submitButton.disabled = true;
    submitButton.textContent = "Sending request…";
    setError("");

    try {
      const response = await fetch(`${apiBase}/api/reservations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          name,
          phone: phoneInput,
          email,
          date: dateInput.value,
          time: selectedTime,
          guests,
          note: reservationForm.elements.note.value.trim(),
          referrer: reservationForm.elements.referrer?.value || "",
          company: reservationForm.elements.company?.value || "",
          requestKey,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "The request could not be sent.");
      showSuccess(data, { name, phone: phoneInput, email });
    } catch (error) {
      const networkFailure = !error || error.name === "TypeError" || /failed to fetch|load failed|networkerror/i.test(error.message || "");
      setError(networkFailure
        ? `We could not reach the reservation desk. Please try again or call ${phone}.`
        : (error.message || `The request could not be sent. Please call ${phone}.`));
      loadSlots();
    } finally {
      submitting = false;
      submitButton.disabled = false;
      submitButton.textContent = label;
    }
  });

  function showSuccess(data, guest) {
    const firstName = guest.name.split(/\s+/)[0];
    successPanel.querySelector("[data-success-name]").textContent = firstName;
    successPanel.querySelector("[data-success-date]").textContent = formatDate(data.date);
    successPanel.querySelector("[data-success-time]").textContent = formatTime(data.time);
    successPanel.querySelector("[data-success-guests]").textContent =
      `${data.guests} ${data.guests === 1 ? "guest" : "guests"}`;
    successPanel.querySelector("[data-success-ref]").textContent = data.id;
    successPanel.querySelector("[data-success-phone]").textContent = guest.phone;

    reservationForm.hidden = true;
    heading.hidden = true;
    successPanel.hidden = false;
    successPanel.focus();
  }
}
