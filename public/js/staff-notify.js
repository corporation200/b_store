(function () {
  'use strict';
  if (typeof io === 'undefined' || !window.showToast) return;
  // Sur la page d'une commande, chat.js gère déjà sa propre connexion.
  var onOrderPage = document.getElementById('messages');
  var socket = io({ transports: ['websocket', 'polling'] });

  function toast(title, text, href) {
    var frag = document.createDocumentFragment();
    var s = document.createElement('strong');
    s.textContent = title;
    frag.appendChild(s);
    frag.appendChild(document.createElement('br'));
    frag.appendChild(document.createTextNode(text));
    window.showToast(frag, href);
  }

  socket.on('order:new', function (d) {
    toast('Nouvelle commande ' + d.reference, d.client + ' — ' + d.total, '/admin/commandes/' + encodeURIComponent(d.reference));
  });
  socket.on('notify', function (d) {
    var current = onOrderPage && onOrderPage.getAttribute('data-ref');
    if (current === d.reference) return;
    toast('Message — ' + d.reference, d.from + ' : ' + d.preview, '/admin/commandes/' + encodeURIComponent(d.reference));
  });
})();
