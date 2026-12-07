(function () {
  'use strict';

  // Menu mobile
  var toggle = document.querySelector('.nav-toggle');
  var nav = document.getElementById('nav');
  if (toggle && nav) {
    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // Confirmation avant action sensible
  document.querySelectorAll('form[data-confirm]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      if (!window.confirm(form.getAttribute('data-confirm'))) e.preventDefault();
    });
  });

  // Envoi automatique des listes déroulantes marquées
  document.querySelectorAll('select[data-autosubmit]').forEach(function (sel) {
    sel.addEventListener('change', function () {
      if (window.confirm('Confirmer le changement de rôle ?')) sel.form.submit();
    });
  });

  // Formulaire de commande : champs de livraison visibles seulement en mode livraison
  var checkout = document.getElementById('checkout-form');
  if (checkout) {
    var fields = checkout.querySelector('[data-delivery-fields]');
    var city = checkout.querySelector('input[name=delivery_city]');
    var update = function () {
      var mode = checkout.querySelector('input[name=delivery_mode]:checked');
      var isDelivery = !mode || mode.value === 'livraison';
      fields.hidden = !isDelivery;
      if (city) city.required = isDelivery;
    };
    checkout.querySelectorAll('input[name=delivery_mode]').forEach(function (r) { r.addEventListener('change', update); });
    update();
    checkout.addEventListener('submit', function () {
      var btn = checkout.querySelector('button[type=submit]');
      setTimeout(function () { btn.disabled = true; btn.textContent = 'Envoi…'; }, 0);
    });
  }

  // Petites notifications
  window.showToast = function (html, href) {
    var box = document.getElementById('toasts');
    if (!box) return;
    var el = document.createElement(href ? 'a' : 'div');
    el.className = 'toast';
    if (href) el.href = href;
    el.appendChild(html);
    box.appendChild(el);
    setTimeout(function () { el.remove(); }, 8000);
  };
})();
