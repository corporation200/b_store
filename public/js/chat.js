(function () {
  'use strict';
  var box = document.getElementById('messages');
  if (!box || typeof io === 'undefined') return;

  var ref = box.getAttribute('data-ref');
  var myId = Number(box.getAttribute('data-user-id'));
  var form = document.getElementById('chat-form');
  var input = document.getElementById('chat-input');
  var fileInput = document.getElementById('chat-file');
  var statusEl = document.getElementById('chat-status');
  var typingEl = document.getElementById('typing');
  var csrf = document.querySelector('meta[name=csrf-token]').getAttribute('content');
  var socket = io({ transports: ['websocket', 'polling'] });

  function scrollBottom() { box.scrollTop = box.scrollHeight; }
  function setStatus(text) { if (statusEl) statusEl.textContent = text || ''; }

  function fmtDate(sql) {
    var d = new Date(String(sql).replace(' ', 'T') + 'Z');
    return d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  }

  // Construit le message avec le DOM (textContent) : aucun HTML injecté possible.
  function render(m) {
    if (box.querySelector('[data-id="' + m.id + '"]')) return;
    var isStaff = m.senderRole === 'staff' || m.senderRole === 'admin';
    var el = document.createElement('div');
    el.className = 'msg ' + (m.kind === 'system' ? 'msg-system' : (m.senderId === myId ? 'msg-mine' : 'msg-other')) + (isStaff ? ' msg-staff' : '');
    el.setAttribute('data-id', m.id);

    if (m.kind !== 'system') {
      var meta = document.createElement('div');
      meta.className = 'msg-meta';
      var name = document.createElement('strong');
      name.textContent = m.senderName;
      meta.appendChild(name);
      if (isStaff) {
        var v = document.createElement('span');
        v.className = 'verified';
        v.textContent = '✔ Personnel vérifié';
        meta.appendChild(v);
      }
      el.appendChild(meta);
    }
    if (m.attachment && /^\/fichiers\/chat\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(m.attachment)) {
      var a = document.createElement('a');
      a.href = m.attachment; a.target = '_blank'; a.rel = 'noopener';
      var img = document.createElement('img');
      img.className = 'msg-img'; img.src = m.attachment; img.alt = 'Pièce jointe';
      img.addEventListener('load', scrollBottom);
      a.appendChild(img);
      el.appendChild(a);
    }
    if (m.body) {
      var body = document.createElement('div');
      body.className = 'msg-body';
      body.textContent = m.body;
      el.appendChild(body);
    }
    var t = document.createElement('time');
    t.className = 'msg-time';
    t.textContent = fmtDate(m.createdAt);
    el.appendChild(t);
    box.appendChild(el);
    scrollBottom();
  }

  socket.on('connect', function () {
    setStatus('');
    socket.emit('join', { ref: ref }, function (res) {
      if (res && res.error) setStatus(res.error);
    });
  });
  socket.on('disconnect', function () { setStatus('Connexion perdue… reconnexion en cours.'); });
  socket.on('connect_error', function () { setStatus('Impossible de se connecter au chat. Rechargez la page.'); });

  socket.on('message', function (m) {
    render(m);
    if (typingEl) typingEl.hidden = true;
    if (m.senderId !== myId && document.visibilityState === 'visible') socket.emit('read', { ref: ref });
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') socket.emit('read', { ref: ref });
  });

  var typingTimer;
  socket.on('typing', function (d) {
    if (!typingEl) return;
    typingEl.textContent = d.name + (d.staff ? ' (personnel)' : '') + ' est en train d\'écrire…';
    typingEl.hidden = false;
    clearTimeout(typingTimer);
    typingTimer = setTimeout(function () { typingEl.hidden = true; }, 3000);
  });

  socket.on('order:update', function (d) {
    var s = document.querySelector('[data-status]');
    if (d.status && s) {
      s.className = 'status status-' + d.status;
      if (d.statusLabel) s.textContent = d.statusLabel;
      if (d.status === 'annulee' || d.status === 'livree') setTimeout(function () { location.reload(); }, 1500);
    }
    var p = document.querySelector('[data-pay]');
    if (d.paymentStatus && p) { p.className = 'pay pay-' + d.paymentStatus; p.textContent = d.paymentLabel; }
    var f = document.querySelector('[data-fee]');
    if (d.deliveryFee && f) f.textContent = d.deliveryFee;
    var tot = document.querySelector('[data-total]');
    if (d.total && tot) tot.textContent = d.total;
  });

  if (form) {
    var lastTyping = 0;
    input.addEventListener('input', function () {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 160) + 'px';
      if (Date.now() - lastTyping > 2000) { lastTyping = Date.now(); socket.emit('typing', { ref: ref }); }
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var body = input.value.trim();
      if (!body) return;
      socket.timeout(8000).emit('message', { ref: ref, body: body }, function (err, res) {
        if (err) return setStatus('Message non envoyé (délai dépassé). Réessayez.');
        if (res && res.error) return setStatus(res.error);
        input.value = '';
        input.style.height = 'auto';
        setStatus('');
      });
    });

    if (fileInput) {
      fileInput.addEventListener('change', function () {
        var file = fileInput.files[0];
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) { setStatus('Image trop lourde (5 Mo max).'); fileInput.value = ''; return; }
        var data = new FormData();
        data.append('file', file);
        data.append('caption', input.value.trim());
        setStatus('Envoi de l\'image…');
        fetch('/commandes/' + encodeURIComponent(ref) + '/piece-jointe', {
          method: 'POST',
          body: data,
          headers: { 'X-CSRF-Token': csrf, 'Accept': 'application/json' },
          credentials: 'same-origin',
        })
          .then(function (r) { return r.json().catch(function () { return { error: 'Erreur d\'envoi.' }; }); })
          .then(function (res) {
            if (res.error) return setStatus(res.error);
            input.value = '';
            setStatus('');
          })
          .catch(function () { setStatus('Erreur réseau lors de l\'envoi.'); })
          .finally(function () { fileInput.value = ''; });
      });
    }
  }

  scrollBottom();
})();
