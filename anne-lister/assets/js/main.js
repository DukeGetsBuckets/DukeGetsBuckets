/* Anne Lister · Revolutionary Women — motion layer
   All on-screen text lives in index.html; this file only animates it. */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasGsap = !!(window.gsap && window.ScrollTrigger);
  root.classList.add('js');

  /* ---------- cipher-style glyphs (decorative; no digits) ---------- */
  var GLYPHS = '∂ϑ∆⊃∇≠∫ϕψΩ∮⊂∴∵◊†‡§¶ϟξλσβγηθ⌒∽≈'.split('');
  function pick() { return GLYPHS[(Math.random() * GLYPHS.length) | 0]; }
  function rand(a, b) { return a + Math.random() * (b - a); }

  var cipherRow = document.querySelector('.hero__cipher');
  var rowGlyphs = [];
  if (cipherRow) {
    var n = window.innerWidth < 720 ? 16 : 24;
    for (var i = 0; i < n; i++) {
      var s = document.createElement('span');
      s.textContent = pick();
      cipherRow.appendChild(s);
      rowGlyphs.push(s);
    }
  }

  var ambient = document.querySelector('.hero__ambient');
  if (ambient) {
    var count = window.innerWidth < 720 ? 14 : 30;
    for (var j = 0; j < count; j++) {
      var g = document.createElement('span');
      g.className = 'glyph-float';
      g.textContent = pick();
      g.style.left = rand(2, 96) + '%';
      g.style.top = rand(4, 92) + '%';
      g.style.fontSize = rand(18, 54) + 'px';
      g.style.setProperty('--o', rand(0.06, 0.2).toFixed(2));
      g.style.setProperty('--dx', rand(-40, 40).toFixed(0) + 'px');
      g.style.setProperty('--dy', rand(-60, 20).toFixed(0) + 'px');
      g.style.setProperty('--r0', rand(-12, 12).toFixed(0) + 'deg');
      g.style.setProperty('--r1', rand(-12, 12).toFixed(0) + 'deg');
      g.style.animationDelay = rand(0.6, 7).toFixed(2) + 's, 0s';
      g.style.animationDuration = '4s, ' + rand(16, 30).toFixed(1) + 's';
      ambient.appendChild(g);
    }
  }

  /* ---------- hero video ---------- */
  var video = document.querySelector('.hero__video');
  if (video) {
    if (reduce) {
      try { video.pause(); } catch (e) {}
      video.removeAttribute('autoplay');
    } else {
      var markReady = function () { video.classList.add('is-ready'); };
      if (video.readyState >= 3) markReady();
      video.addEventListener('canplay', markReady, { once: true });
      var p = video.play && video.play();
      if (p && p.catch) p.catch(function () {});
    }
  }

  /* ---------- chapter label ---------- */
  var chapter = document.querySelector('.chapter');
  var chapterLabel = document.querySelector('.chapter__label');
  function setChapter(name) {
    if (!chapter) return;
    chapterLabel.textContent = name;
    chapter.classList.toggle('is-on', name !== 'Prologue');
    chapter.classList.toggle('is-light', name === 'Relevance Today');
  }

  /* ---------- reduced motion / no GSAP: fade only ---------- */
  if (reduce || !hasGsap) {
    root.classList.add('reduced');
    var targets = document.querySelectorAll('[data-reveal], .card');
    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); }
        });
      }, { rootMargin: '0px 0px -10% 0px' });
      targets.forEach(function (t) { io.observe(t); });
      var cio = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) { if (e.isIntersecting) setChapter(e.target.getAttribute('data-chapter')); });
      }, { rootMargin: '-45% 0px -50% 0px' });
      document.querySelectorAll('[data-chapter]').forEach(function (c) { cio.observe(c); });
    } else {
      targets.forEach(function (t) { t.classList.add('is-in'); });
    }
    document.querySelectorAll('.tl-item').forEach(function (t) { t.classList.add('is-lit'); });
    if (hasGsap) { gsap.set('.hero__title, .hero__sub, .hero__dates, .hero__eyebrow', { opacity: 1 }); }
    return;
  }

  /* ======================= full motion ======================= */
  gsap.registerPlugin(ScrollTrigger);
  gsap.defaults({ ease: 'power3.out' });

  /* hero intro */
  var letters = gsap.utils.toArray('.hero__word > span');
  var intro = gsap.timeline({ delay: 0.25 });
  intro
    .from('.hero__eyebrow', { opacity: 0, y: 14, duration: 1 })
    .from(letters, { opacity: 0, yPercent: 40, filter: 'blur(12px)', duration: 1.4, stagger: 0.06, ease: 'expo.out' }, '-=0.6')
    .from('.hero__sub', { opacity: 0, y: 18, filter: 'blur(6px)', duration: 1.2 }, '-=0.9')
    .from(rowGlyphs, {
      opacity: 0,
      x: function () { return rand(-window.innerWidth * 0.35, window.innerWidth * 0.45); },
      y: function () { return rand(-window.innerHeight * 0.45, window.innerHeight * 0.3); },
      rotation: function () { return rand(-180, 180); },
      scale: function () { return rand(1.4, 3); },
      filter: 'blur(8px)',
      duration: 2.6,
      stagger: { each: 0.05, from: 'random' },
      ease: 'expo.out'
    }, '-=0.8')
    .from('.hero__dates > *', { opacity: 0, y: 12, duration: 1, stagger: 0.08 }, '-=1.6')
    .from('.scrollcue', { opacity: 0, duration: 1 }, '-=0.6');

  /* glyphs in the row occasionally re-cipher */
  setInterval(function () {
    if (document.hidden || !rowGlyphs.length) return;
    var el = rowGlyphs[(Math.random() * rowGlyphs.length) | 0];
    gsap.to(el, { opacity: 0, duration: 0.35, onComplete: function () { el.textContent = pick(); gsap.to(el, { opacity: 1, duration: 0.6 }); } });
  }, 900);

  /* hero parallax on scroll */
  gsap.to('.hero__media', { yPercent: 18, scale: 1.06, ease: 'none', scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true } });
  gsap.to('.hero__inner', { yPercent: -22, opacity: 0.1, ease: 'none', scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true } });

  /* progress bar */
  gsap.to('.progress span', { scaleX: 1, ease: 'none', scrollTrigger: { trigger: document.body, start: 'top top', end: 'bottom bottom', scrub: 0.3 } });

  /* chapter label */
  document.querySelectorAll('[data-chapter]').forEach(function (sec) {
    ScrollTrigger.create({
      trigger: sec, start: 'top 50%', end: 'bottom 50%',
      onToggle: function (self) { if (self.isActive) setChapter(sec.getAttribute('data-chapter')); }
    });
  });

  /* generic reveals */
  gsap.utils.toArray('[data-reveal="up"]').forEach(function (el) {
    gsap.fromTo(el, { opacity: 0, y: 34 }, { opacity: 1, y: 0, duration: 1.1, scrollTrigger: { trigger: el, start: 'top 88%' } });
  });
  gsap.utils.toArray('[data-reveal="fade"]').forEach(function (el) {
    gsap.fromTo(el, { opacity: 0, scale: 0.97 }, { opacity: 1, scale: 1, duration: 1.6, scrollTrigger: { trigger: el, start: 'top 85%' } });
  });
  gsap.utils.toArray('[data-reveal="lines"]').forEach(function (el) {
    gsap.from(el.querySelectorAll('.ln > span'), { yPercent: 110, duration: 1.15, ease: 'expo.out', stagger: 0.12, scrollTrigger: { trigger: el, start: 'top 88%' } });
  });
  /* "who" lines: sequential, line by line */
  var whoLines = gsap.utils.toArray('.who__lines .ln > span');
  gsap.from(whoLines, { yPercent: 110, opacity: 0, duration: 1.2, ease: 'expo.out', stagger: 0.35, scrollTrigger: { trigger: '.who__lines', start: 'top 80%' } });
  gsap.from('.ln-item', { borderLeftColor: 'rgba(201,162,75,0)', duration: 1.2, stagger: 0.35, scrollTrigger: { trigger: '.who__lines', start: 'top 80%' } });

  /* parallax images */
  gsap.utils.toArray('[data-parallax]').forEach(function (img) {
    var amt = parseFloat(img.getAttribute('data-parallax')) || 12;
    gsap.fromTo(img, { yPercent: -amt / 2 }, { yPercent: amt / 2, ease: 'none', scrollTrigger: { trigger: img.closest('section') || img, start: 'top bottom', end: 'bottom top', scrub: true } });
  });

  /* diaries ring: draw one-sixth */
  gsap.fromTo('.ring__arc', { strokeDashoffset: 0.1667 }, { strokeDashoffset: 0, duration: 1.8, ease: 'power2.inOut', scrollTrigger: { trigger: '.stat--ring', start: 'top 85%' } });

  /* review cards flip in */
  gsap.fromTo('.card',
    { opacity: 0, rotationY: -75, x: -40, transformOrigin: '0% 50%' },
    { opacity: 1, rotationY: 0, x: 0, duration: 1.4, ease: 'expo.out', stagger: 0.22, scrollTrigger: { trigger: '.cards', start: 'top 78%' } });

  /* pressure icons draw, then press */
  gsap.utils.toArray('.pressure').forEach(function (p, idx) {
    var tl = gsap.timeline({ scrollTrigger: { trigger: p, start: 'top 82%' }, delay: idx * 0.15 });
    tl.fromTo(p.querySelector('.p-ring'), { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 1.4, ease: 'power2.inOut' })
      .fromTo(p.querySelectorAll('.p-draw > *'), { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 1.1, stagger: 0.12, ease: 'power2.inOut' }, '-=0.8')
      .add(function () { p.classList.add('is-pressing'); });
  });

  /* timeline: gold line draws with scroll, nodes light as it passes */
  gsap.fromTo('.tl-line span', { scaleY: 0 }, { scaleY: 1, ease: 'none', scrollTrigger: { trigger: '.timeline', start: 'top 60%', end: 'bottom 60%', scrub: 0.4 } });
  gsap.utils.toArray('.tl-item').forEach(function (item, k) {
    var card = item.querySelector('.tl-card');
    var fromX = window.innerWidth < 720 ? 30 : (k % 2 === 0 ? -40 : 40);
    ScrollTrigger.create({ trigger: item, start: 'center 60%', onEnter: function () { item.classList.add('is-lit'); }, onLeaveBack: function () { item.classList.remove('is-lit'); } });
    gsap.fromTo(card, { opacity: 0, x: fromX }, { opacity: 1, x: 0, duration: 1, scrollTrigger: { trigger: item, start: 'top 85%' } });
  });
  gsap.fromTo('.tl-break', { opacity: 0 }, { opacity: 1, duration: 1, scrollTrigger: { trigger: '.tl-break', start: 'top 80%' } });

  /* route map: pinned on desktop, the route draws with scroll */
  var mm = gsap.matchMedia();
  function mapTimeline() {
    var tl = gsap.timeline({ defaults: { ease: 'none' } });
    tl.fromTo('.m-route', { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 1 }, 0)
      .fromTo('.m-pin--h, .m-label--h', { opacity: 0 }, { opacity: 1, duration: 0.08 }, 0)
      .fromTo('.m-pin--s, .m-label--s', { opacity: 0 }, { opacity: 1, duration: 0.08 }, 0.36)
      .fromTo('.m-pin--k, .m-label--k', { opacity: 0 }, { opacity: 1, duration: 0.08 }, 0.94);
    return tl;
  }
  mm.add('(min-width: 981px)', function () {
    var tl = mapTimeline();
    ScrollTrigger.create({ trigger: '.mappin', start: 'top top', end: '+=140%', pin: true, scrub: 0.6, animation: tl, anticipatePin: 1, refreshPriority: 1 });
  });
  mm.add('(max-width: 980px)', function () {
    var tl = mapTimeline();
    ScrollTrigger.create({ trigger: '.map', start: 'top 80%', end: 'bottom 35%', scrub: 0.6, animation: tl });
  });

  /* reach ripple */
  gsap.fromTo('.rp', { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 1.4, stagger: 0.25, ease: 'power2.inOut', scrollTrigger: { trigger: '.ripple', start: 'top 85%' } });
  gsap.fromTo('.rp-l', { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.8, stagger: 0.25, delay: 0.4, scrollTrigger: { trigger: '.ripple', start: 'top 85%' } });

  /* relevance points: line by line */
  gsap.utils.toArray('.point').forEach(function (pt) {
    gsap.fromTo(pt.querySelector('.fleuron'), { opacity: 0, rotate: -40, scale: 0.6 }, { opacity: 1, rotate: 0, scale: 1, duration: 1.2, scrollTrigger: { trigger: pt, start: 'top 85%' } });
  });

  ScrollTrigger.sort();
  window.addEventListener('load', function () { ScrollTrigger.refresh(); });

  /* ---------- ember & dust particles ---------- */
  var canvas = document.querySelector('.embers');
  if (canvas && canvas.getContext) {
    var ctx = canvas.getContext('2d');
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var W = 0, H = 0, parts = [];
    var N = window.innerWidth < 720 ? 22 : 44;
    function resize() {
      W = canvas.clientWidth; H = canvas.clientHeight;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function spawn(p, fresh) {
      p.x = Math.random() * W;
      p.y = fresh ? Math.random() * H : H + 10;
      p.r = rand(0.6, 2.1);
      p.vy = rand(0.12, 0.42);
      p.vx = rand(-0.12, 0.12);
      p.a = rand(0.15, 0.55);
      p.t = Math.random() * Math.PI * 2;
      p.ember = Math.random() < 0.35;
      return p;
    }
    resize();
    for (var q = 0; q < N; q++) parts.push(spawn({}, true));
    window.addEventListener('resize', resize);
    (function frame() {
      if (!document.hidden) {
        ctx.clearRect(0, 0, W, H);
        for (var m = 0; m < parts.length; m++) {
          var p = parts[m];
          p.t += 0.012;
          p.y -= p.vy;
          p.x += p.vx + Math.sin(p.t) * 0.18;
          if (p.y < -10) spawn(p, false);
          var flick = p.ember ? (0.65 + 0.35 * Math.sin(p.t * 3)) : 1;
          ctx.beginPath();
          ctx.fillStyle = p.ember
            ? 'rgba(232,150,70,' + (p.a * flick).toFixed(3) + ')'
            : 'rgba(243,226,180,' + (p.a * 0.55).toFixed(3) + ')';
          ctx.shadowColor = p.ember ? 'rgba(232,150,70,.8)' : 'rgba(243,226,180,.4)';
          ctx.shadowBlur = p.ember ? 8 : 3;
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      requestAnimationFrame(frame);
    })();
  }
})();
