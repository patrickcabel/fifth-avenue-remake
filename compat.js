/* Small compatibility shims for older iPad Safari and other older browsers.
   Load this before any other dashboard script. */
(() => {
  "use strict";

  // AbortSignal.timeout landed in Safari 16.4. Without it every fetch() call
  // that passes a timeout signal throws before the request is even sent, which
  // makes the whole dashboard look disconnected. Shim it when missing.
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout !== "function") {
    AbortSignal.timeout = function timeout(ms) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        const reason = typeof DOMException === "function"
          ? new DOMException("The operation timed out.", "TimeoutError")
          : new Error("The operation timed out.");
        controller.abort(reason);
      }, Math.max(0, Number(ms) || 0));
      if (typeof timer.unref === "function") timer.unref();
      controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      return controller.signal;
    };
  }

  // <dialog> showModal/close landed in Safari 15.4. Older iPads still get the
  // markup, so emulate the small surface the dashboard relies on.
  if (typeof HTMLDialogElement !== "undefined") {
    const proto = HTMLDialogElement.prototype;
    if (typeof proto.showModal !== "function") {
      proto.showModal = function showModal() {
        this.setAttribute("open", "");
        this.dataset.modal = "true";
      };
    }
    if (typeof proto.show !== "function") {
      proto.show = function show() {
        this.setAttribute("open", "");
      };
    }
    if (typeof proto.close !== "function") {
      proto.close = function close(value) {
        this.removeAttribute("open");
        delete this.dataset.modal;
        this.dispatchEvent(new Event("close"));
        if (value !== undefined) this.returnValue = value;
      };
    }
  }
})();
