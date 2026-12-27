document.querySelectorAll(".nav-wrap").forEach((navWrap) => {
  const toggle = navWrap.querySelector(".nav-toggle");
  const nav = navWrap.querySelector(".main-nav");

  if (!toggle || !nav) return;

  const closeNavigation = () => {
    navWrap.classList.remove("nav-open");
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-label", "Open navigation");
  };

  toggle.addEventListener("click", () => {
    const isOpen = toggle.getAttribute("aria-expanded") === "true";
    navWrap.classList.toggle("nav-open", !isOpen);
    toggle.setAttribute("aria-expanded", String(!isOpen));
    toggle.setAttribute("aria-label", isOpen ? "Open navigation" : "Close navigation");
  });

  nav.addEventListener("click", (event) => {
    if (event.target.closest("a")) closeNavigation();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeNavigation();
  });

  document.addEventListener("click", (event) => {
    if (!navWrap.contains(event.target)) closeNavigation();
  });
});

const menuSearch = document.querySelector("#menu-search-input");

if (menuSearch) {
  const status = document.querySelector("#menu-search-status");
  const categories = [...document.querySelectorAll(".menu-category")];

  menuSearch.closest("form").addEventListener("submit", (event) => {
    event.preventDefault();
  });

  menuSearch.addEventListener("input", () => {
    const query = menuSearch.value.trim().toLocaleLowerCase();
    let visibleItems = 0;

    categories.forEach((category) => {
      const title = category.querySelector("summary h2").textContent.trim().toLocaleLowerCase();
      const rows = [...category.querySelectorAll(".menu-price-list li")];
      const titleMatches = query !== "" && title.includes(query);
      let categoryItems = 0;

      rows.forEach((row) => {
        const rowMatches = query === "" || titleMatches || row.textContent.toLocaleLowerCase().includes(query);
        row.hidden = !rowMatches;
        if (rowMatches) categoryItems += 1;
      });

      category.hidden = query !== "" && categoryItems === 0;
      category.open = query !== "" && categoryItems > 0;
      visibleItems += categoryItems;
    });

    if (query === "") {
      status.textContent = "";
    } else if (visibleItems === 0) {
      status.textContent = `No dishes found for “${menuSearch.value.trim()}”.`;
    } else {
      status.textContent = `${visibleItems} ${visibleItems === 1 ? "dish" : "dishes"} found.`;
    }
  });
}

const siteHeader = document.querySelector(".site-header");

if (siteHeader) {
  const updateHeader = () => {
    siteHeader.classList.toggle("is-scrolled", window.scrollY > 12);
  };

  updateHeader();
  window.addEventListener("scroll", updateHeader, { passive: true });
}

const revealSelector = [
  ".intro-band p",
  ".section-heading",
  ".feature-card",
  ".menu-preview",
  ".review-card",
  ".promo-card",
  ".split-copy",
  ".split-image",
  ".deals-carousel",
  ".callout-panel",
  ".feedback-copy",
  ".feedback-form",
  ".info-card",
  ".story-card",
  ".gallery-card",
  ".contact-card",
  ".faq-item",
  ".form-card",
  ".karaoke-hero-copy > *",
  ".page-hero .container > *",
].join(",");

const revealTargets = [...document.querySelectorAll(revealSelector)];
const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

if (revealTargets.length && "IntersectionObserver" in window && !prefersReducedMotion) {
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      });
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 }
  );

  const groupSelector = ".feature-card, .menu-preview, .review-card, .promo-card, .info-card, .gallery-card";

  revealTargets.forEach((element) => {
    const group = [...element.parentElement.children].filter((sibling) =>
      sibling.matches(groupSelector)
    );
    const index = group.indexOf(element);

    if (index > 0) {
      element.style.transitionDelay = `${Math.min(index, 4) * 70}ms`;
    }

    element.classList.add("reveal");
    observer.observe(element);
  });
}

const dealCarousels = [...document.querySelectorAll("[data-deals-carousel]")];

dealCarousels.forEach((carousel) => {
  const track = carousel.querySelector(".deals-track");
  const viewport = carousel.querySelector(".deals-viewport");
  const slides = [...carousel.querySelectorAll(".deal-slide")];
  const dots = [...carousel.querySelectorAll("[data-deals-dot]")];
  const prevButton = carousel.querySelector("[data-deals-prev]");
  const nextButton = carousel.querySelector("[data-deals-next]");
  const toggle = carousel.querySelector("[data-deals-toggle]");
  const status = carousel.querySelector("[data-deals-status]");
  const todayLabel = document.querySelector("[data-deals-today]");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (!track || !viewport || slides.length < 2) return;

  let index = 0;
  let timer = null;
  let paused = false;
  let userPaused = reduceMotion;
  let visible = true;

  const today = new Date().getDay();
  const todayIndex = slides.findIndex((slide) =>
    String(slide.dataset.days || "")
      .split(",")
      .map(Number)
      .includes(today)
  );

  if (todayIndex >= 0) index = todayIndex;

  if (todayLabel && todayIndex >= 0) {
    todayLabel.textContent = "Today's deal · " + (slides[todayIndex].dataset.dayLabel || "");
    todayLabel.hidden = false;
  }

  const updateToggle = () => {
    if (!toggle) return;
    toggle.setAttribute("aria-pressed", String(userPaused));
    toggle.setAttribute(
      "aria-label",
      userPaused ? "Play automatic rotation" : "Pause automatic rotation"
    );
  };

  const apply = (announce) => {
    track.style.transform = "translateX(-" + index * 100 + "%)";

    slides.forEach((slide, slideIndex) => {
      const active = slideIndex === index;
      slide.classList.toggle("is-active", active);
      slide.setAttribute("aria-hidden", String(!active));
      if (active) {
        slide.removeAttribute("inert");
      } else {
        slide.setAttribute("inert", "");
      }
    });

    dots.forEach((dot, dotIndex) => {
      const active = dotIndex === index;
      dot.classList.toggle("is-active", active);
      if (active) {
        dot.setAttribute("aria-current", "true");
      } else {
        dot.removeAttribute("aria-current");
      }
    });

    if (status && announce) {
      status.textContent = "Showing " + (slides[index].dataset.dayLabel || "deal") + " deal.";
    }
  };

  const go = (nextIndex, announce = true) => {
    index = (nextIndex + slides.length) % slides.length;
    apply(announce);
  };

  const stop = () => {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  };

  const start = () => {
    stop();
    if (reduceMotion || userPaused || document.hidden || !visible) return;

    timer = window.setInterval(() => {
      if (!paused) go(index + 1, false);
    }, 7000);
  };

  prevButton?.addEventListener("click", () => {
    go(index - 1);
    start();
  });

  nextButton?.addEventListener("click", () => {
    go(index + 1);
    start();
  });

  dots.forEach((dot) => {
    dot.addEventListener("click", () => {
      go(Number(dot.dataset.dealsDot));
      start();
    });
  });

  toggle?.addEventListener("click", () => {
    userPaused = !userPaused;
    updateToggle();
    if (userPaused) {
      stop();
    } else {
      start();
    }
  });

  carousel.addEventListener("mouseenter", () => {
    paused = true;
  });

  carousel.addEventListener("mouseleave", () => {
    paused = false;
  });

  carousel.addEventListener("focusin", () => {
    paused = true;
  });

  carousel.addEventListener("focusout", (event) => {
    if (!carousel.contains(event.relatedTarget)) paused = false;
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stop();
    } else {
      start();
    }
  });

  viewport.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(index - 1);
      start();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(index + 1);
      start();
    }
  });

  let pointerStart = null;

  viewport.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse") return;
    pointerStart = event.clientX;
  });

  viewport.addEventListener("pointerup", (event) => {
    if (pointerStart === null) return;
    const delta = event.clientX - pointerStart;
    pointerStart = null;
    if (Math.abs(delta) > 40) {
      go(index + (delta < 0 ? 1 : -1));
      start();
    }
  });

  viewport.addEventListener("pointercancel", () => {
    pointerStart = null;
  });

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          visible = entry.isIntersecting;
          if (visible) {
            start();
          } else {
            stop();
          }
        });
      },
      { threshold: 0.25 }
    );

    observer.observe(carousel);
  }

  updateToggle();
  apply(false);
  start();
});
