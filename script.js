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
