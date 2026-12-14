/* Case studies — the motion and the second live device of every project page (assets/css/case.css).
   · features, research and pictures come in as they reach the screen (IntersectionObserver), then follow the
     scroll a little (one rAF per scroll: transform only — a slow parallax and a slight tilt that settles at the
     centre of the screen); the stars behind drift at three depths
   · the prototype at the end ([data-cs-try]) is loaded only when you get near it, and only one of the two live
     devices (the hero's, the end's) runs at a time: the other gives its iframe back and shows its poster
   · prefers-reduced-motion: nothing moves, everything is simply there */
(function () {
  'use strict';
  var root = document.documentElement;
  var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasIO = 'IntersectionObserver' in window;
  if (!calm && hasIO) root.classList.add('cs-motion');

  function ready(fn) { if (document.readyState !== 'loading') fn(); else document.addEventListener('DOMContentLoaded', fn); }

  ready(function () {
    var main = document.querySelector('.cs'); if (!main) return;

    /* ---------- come in once ---------- */
    var rising = [].slice.call(document.querySelectorAll('.cs-feat, [data-cs-rise], .cs-bars'));
    if (!root.classList.contains('cs-motion')) rising.forEach(function (el) { el.classList.add('is-in'); });
    else {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) {
          if (!e.isIntersecting) return;
          var el = e.target; el.classList.add('is-in'); io.unobserve(el);
          if (el.classList.contains('cs-feat')) setTimeout(function () { el.classList.add('is-settled'); }, 1350);
        });
      }, { rootMargin: '0px 0px -14% 0px', threshold: 0.12 });
      rising.forEach(function (el) { io.observe(el); });
    }

    /* ---------- follow the scroll: parallax, tilt, stars ---------- */
    if (root.classList.contains('cs-motion')) {
      var feats = [].slice.call(document.querySelectorAll('.cs-feat'));
      var seen = new Set();
      var vio = new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) seen.add(e.target); else seen.delete(e.target); });
        kick();
      }, { rootMargin: '10% 0px' });
      feats.forEach(function (f) { vio.observe(f); });
      var stars = [].slice.call(document.querySelectorAll('.cs-space i'));
      var orbit = document.querySelector('.cs-orbit');
      var raf = 0;
      function kick() { if (!raf) raf = requestAnimationFrame(frame); }
      function frame() {
        raf = 0;
        var vh = window.innerHeight, y = window.scrollY;
        stars.forEach(function (s, i) { s.style.transform = 'translate3d(0,' + (-y * [0.03, 0.07, 0.13][i]).toFixed(1) + 'px,0)'; });
        if (orbit) orbit.style.setProperty('--py', (y * 0.25).toFixed(1) + 'px');
        seen.forEach(function (f) {
          var r = f.getBoundingClientRect();
          var p = Math.max(-1, Math.min(1, (r.top + r.height / 2 - vh / 2) / vh));     // -1 above … 0 centred … 1 below
          var wide = f.parentNode.classList.contains('cs-feats--wide');
          f.style.setProperty('--py', (p * -46).toFixed(1) + 'px');
          f.style.setProperty('--tilt-x', (wide ? p * 9 : p * 4).toFixed(2) + 'deg');
          f.style.setProperty('--tilt-y', (wide ? 0 : (f.matches(':nth-child(even)') ? 1 : -1) * p * 9).toFixed(2) + 'deg');
        });
      }
      window.addEventListener('scroll', kick, { passive: true });
      window.addEventListener('resize', kick);
      kick();
    }

    /* ---------- one live device at a time ---------- */
    var hero = document.querySelector('.cs-hero .case-plate--try');
    var end = document.querySelector('[data-cs-try]');
    if (!end || !hasIO) { if (end) load(end); return; }
    function frameOf(plate) { return plate && plate.querySelector('iframe'); }
    function srcOf(plate) { var f = frameOf(plate); return f && (f.getAttribute('data-cs-src') || f.getAttribute('data-src')); }
    function load(plate) {
      var f = frameOf(plate); if (!f) return;
      var want = srcOf(plate);
      if (plate._on && f.getAttribute('src') === want) return;
      plate._on = true;
      plate.setAttribute('data-cs-idle', '');
      f.addEventListener('load', function done() { f.removeEventListener('load', done); if (plate._on) plate.removeAttribute('data-cs-idle'); });
      f.setAttribute('src', want);
    }
    function unload(plate) {
      var f = frameOf(plate); if (!f || !plate._on) return;
      plate._on = false;
      plate.setAttribute('data-cs-idle', '');
      f.setAttribute('src', 'about:blank');
    }
    if (hero) hero._on = true;                       // main.js started it
    end.setAttribute('data-cs-idle', '');
    var near = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (!e.isIntersecting) return;
        if (e.target === end) { load(end); if (hero) unload(hero); }
        else if (e.target === hero) { load(hero); unload(end); }
      });
    }, { rootMargin: '600px 0px' });
    near.observe(end); if (hero) near.observe(hero);
  });
})();
