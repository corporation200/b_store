(function () {
  'use strict';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- En-tête : opaque après défilement ----------
  var header = document.querySelector('.site-header');
  if (document.body.classList.contains('home') && header) {
    var onScroll = function () { header.classList.toggle('scrolled', window.scrollY > 40); };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // ---------- Apparition au défilement ----------
  var reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !reduce) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add('in'); });
  }

  // ---------- Vidéos lancées seulement quand elles sont visibles ----------
  var lazyVideos = document.querySelectorAll('video[data-autoplay-inview]');
  if ('IntersectionObserver' in window) {
    var vio = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        var v = e.target;
        if (e.isIntersecting && !reduce) { v.play().catch(function () {}); } else { v.pause(); }
      });
    }, { threshold: 0.2 });
    lazyVideos.forEach(function (v) { vio.observe(v); });
  }
  if (reduce) document.querySelectorAll('video[autoplay]').forEach(function (v) { v.pause(); });

  // ---------- Braises qui s'envolent ----------
  var canvas = document.querySelector('.embers');
  if (canvas && !reduce) {
    var ctx = canvas.getContext('2d');
    var parts = [];
    var W = 0, H = 0, dpr = Math.min(window.devicePixelRatio || 1, 2);
    var running = true;
    var resize = function () {
      W = canvas.clientWidth; H = canvas.clientHeight;
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    var spawn = function (initial) {
      return {
        x: Math.random() * W,
        y: initial ? Math.random() * H : H + 10,
        r: Math.random() * 2.2 + 0.6,
        vy: -(Math.random() * 0.9 + 0.35),
        vx: (Math.random() - 0.5) * 0.3,
        life: 0,
        max: Math.random() * 500 + 300,
        hue: 20 + Math.random() * 25,
        wob: Math.random() * Math.PI * 2,
      };
    };
    resize();
    var count = W < 700 ? 35 : 75;
    for (var i = 0; i < count; i++) parts.push(spawn(true));
    window.addEventListener('resize', resize);
    var heroObs = new IntersectionObserver(function (en) { running = en[0].isIntersecting; if (running) requestAnimationFrame(tick); });
    heroObs.observe(canvas);
    var tick = function () {
      if (!running) return;
      ctx.clearRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      for (var j = 0; j < parts.length; j++) {
        var p = parts[j];
        p.life++; p.wob += 0.03;
        p.x += p.vx + Math.sin(p.wob) * 0.35; p.y += p.vy;
        var t = p.life / p.max;
        var a = t < 0.1 ? t * 10 : 1 - t;
        if (p.y < -10 || t >= 1) { parts[j] = spawn(false); continue; }
        var g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4);
        g.addColorStop(0, 'hsla(' + p.hue + ',100%,70%,' + (a * 0.95) + ')');
        g.addColorStop(1, 'hsla(' + p.hue + ',100%,50%,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 4, 0, Math.PI * 2); ctx.fill();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ---------- Effet 3D au survol des tuiles ----------
  if (!reduce && window.matchMedia('(hover: hover)').matches) {
    document.querySelectorAll('[data-tilt]').forEach(function (el) {
      el.addEventListener('mousemove', function (e) {
        var r = el.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width - 0.5;
        var y = (e.clientY - r.top) / r.height - 0.5;
        el.style.transform = 'perspective(900px) rotateY(' + (x * 6) + 'deg) rotateX(' + (-y * 6) + 'deg)';
      });
      el.addEventListener('mouseleave', function () { el.style.transform = ''; });
    });
  }

  // ---------- Parallaxe douce ----------
  var plx = document.querySelectorAll('[data-parallax]');
  if (plx.length && !reduce) {
    var ticking = false;
    var update = function () {
      var vh = window.innerHeight;
      plx.forEach(function (el) {
        var r = el.getBoundingClientRect();
        if (r.bottom < 0 || r.top > vh) return;
        var progress = (r.top + r.height / 2 - vh / 2) / vh;
        var target = el.tagName === 'IMG' ? el : el.querySelector('img');
        if (target) target.style.transform = 'translateY(' + (progress * -40).toFixed(1) + 'px)';
      });
      ticking = false;
    };
    window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    update();
  }
})();
