/* BrandLens site interactions: sticky header, mobile nav, reveal-on-scroll. */
(function () {
  'use strict';

  document.documentElement.classList.add('js');

  const header = document.getElementById('siteHeader');
  const toggle = document.getElementById('navToggle');
  const links = document.getElementById('navLinks');

  function setHeaderState() {
    if (!header) return;
    header.classList.toggle('scrolled', window.scrollY > 24);
  }

  function closeMenu() {
    if (!links || !toggle) return;
    links.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('menu-open');
    header.classList.toggle('solid', links.classList.contains('open') || window.scrollY > 24);
  }
  function openMenu() {
    if (!links || !toggle) return;
    links.classList.add('open');
    toggle.setAttribute('aria-expanded', 'true');
    document.body.classList.add('menu-open');
    header.classList.add('solid');
  }

  if (toggle && links) {
    toggle.addEventListener('click', () => {
      if (links.classList.contains('open')) closeMenu();
      else openMenu();
    });
    links.querySelectorAll('a').forEach((a) => a.addEventListener('click', closeMenu));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeMenu();
    });
    document.addEventListener('click', (e) => {
      if (!links.classList.contains('open')) return;
      if (links.contains(e.target) || toggle.contains(e.target)) return;
      closeMenu();
    });
  }

  window.addEventListener('scroll', setHeaderState, { passive: true });
  setHeaderState();

  /* Reveal blocks as they enter the viewport. If IntersectionObserver is
     unavailable, show everything immediately. */
  const revealEls = Array.prototype.slice.call(document.querySelectorAll('.reveal'));
  if (!('IntersectionObserver' in window)) {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  } else {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealEls.forEach((el) => io.observe(el));
  }
})();
