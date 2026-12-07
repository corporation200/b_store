const fs = require('fs');
const path = require('path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const config = require('../config');
const chat = require('../chat');
const { requireAuth, csrfCheck, isStaff } = require('../middleware');
const { chatUpload, validateUploaded } = require('../uploads');
const { generateReference, isPhone, str, formatPrice, CLOSED_STATUSES } = require('../utils');

const router = express.Router();

const stmtProduct = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1');

/** Lit le panier de session et recalcule tout côté serveur (les prix ne viennent jamais du navigateur). */
function loadCart(req) {
  const cart = req.session.cart || {};
  const items = [];
  let subtotal = 0;
  for (const [id, qty] of Object.entries(cart)) {
    const product = stmtProduct.get(Number(id));
    if (!product || product.on_quote) { delete cart[id]; continue; }
    const quantity = Math.max(product.min_qty, Math.min(qty, product.stock ?? 100000));
    const lineTotal = product.price * quantity;
    subtotal += lineTotal;
    items.push({ product, quantity, lineTotal, adjusted: quantity !== qty });
  }
  return { items, subtotal };
}

function parseQty(v) {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n > 0 && n <= 100000 ? n : null;
}

// ---------------- Panier ----------------
router.get('/panier', (req, res) => {
  const { items, subtotal } = loadCart(req);
  res.render('cart', { title: 'Mon panier', items, subtotal });
});

router.post('/panier/ajouter', (req, res) => {
  const product = stmtProduct.get(Number(req.body.product_id));
  const qty = parseQty(req.body.quantity);
  if (!product || !qty) {
    req.flash('error', 'Produit ou quantité invalide.');
    return res.redirect('/catalogue');
  }
  if (product.on_quote) {
    req.flash('info', 'Ce produit est vendu sur devis : décrivez votre projet ci-dessous.');
    return res.redirect('/produit/' + product.slug);
  }
  const cart = req.session.cart || {};
  if (Object.keys(cart).length >= 50 && !cart[product.id]) {
    req.flash('error', 'Panier plein.');
    return res.redirect('/panier');
  }
  let newQty = Math.max(product.min_qty, (cart[product.id] || 0) + qty);
  if (product.stock !== null && newQty > product.stock) {
    newQty = product.stock;
    req.flash('info', `Stock limité : ${product.stock} ${product.unit} disponible(s).`);
  }
  if (newQty <= 0) {
    req.flash('error', 'Ce produit est en rupture de stock.');
    return res.redirect('/produit/' + product.slug);
  }
  cart[product.id] = newQty;
  req.session.cart = cart;
  req.flash('success', `« ${product.name} » ajouté au panier.`);
  res.redirect(req.body.redirect === 'panier' ? '/panier' : '/produit/' + product.slug);
});

router.post('/panier/modifier', (req, res) => {
  const cart = req.session.cart || {};
  const id = String(Number(req.body.product_id));
  const qty = parseQty(req.body.quantity);
  if (cart[id] && qty) cart[id] = qty;
  req.session.cart = cart;
  res.redirect('/panier');
});

router.post('/panier/retirer', (req, res) => {
  const cart = req.session.cart || {};
  delete cart[String(Number(req.body.product_id))];
  req.session.cart = cart;
  res.redirect('/panier');
});

// ---------------- Commande ----------------
const orderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) => {
    req.flash('error', 'Trop de commandes en peu de temps. Contactez-nous directement.');
    res.redirect('/panier');
  },
});

function pendingCount(userId) {
  return db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE user_id = ? AND status IN ('nouvelle','en_discussion')`).get(userId).n;
}

router.get('/commande', requireAuth, (req, res) => {
  const { items, subtotal } = loadCart(req);
  if (!items.length) {
    req.flash('info', 'Votre panier est vide.');
    return res.redirect('/catalogue');
  }
  const form = { contact_name: req.user.name, contact_phone: req.user.phone, delivery_mode: 'livraison' };
  res.render('checkout', { title: 'Finaliser la commande', items, subtotal, form, errors: [] });
});

router.post('/commande', requireAuth, orderLimiter, (req, res, next) => {
  const { items, subtotal } = loadCart(req);
  if (!items.length) return res.redirect('/panier');

  const form = {
    contact_name: str(req.body.contact_name, 80),
    contact_phone: str(req.body.contact_phone, 20),
    delivery_mode: req.body.delivery_mode === 'retrait' ? 'retrait' : 'livraison',
    delivery_city: str(req.body.delivery_city, 80),
    delivery_address: str(req.body.delivery_address, 300),
    delivery_date_wish: str(req.body.delivery_date_wish, 20),
    notes: str(req.body.notes, 1000),
  };
  const errors = [];
  if (isStaff(req.user)) errors.push('Les comptes du personnel ne peuvent pas passer commande. Utilisez un compte client.');
  if (form.contact_name.length < 2) errors.push('Indiquez le nom de la personne à contacter.');
  if (!isPhone(form.contact_phone)) errors.push('Téléphone de contact invalide.');
  if (form.delivery_mode === 'livraison' && form.delivery_city.length < 2) errors.push('Indiquez la ville (ou le quartier) de livraison.');
  if (form.delivery_date_wish && !/^\d{4}-\d{2}-\d{2}$/.test(form.delivery_date_wish)) errors.push('Date souhaitée invalide.');
  if (!req.body.confirm) errors.push('Vous devez confirmer votre commande.');
  if (pendingCount(req.user.id) >= config.maxPendingOrders) {
    errors.push(`Vous avez déjà ${config.maxPendingOrders} commande(s) en attente. Finalisez-les avec notre personnel dans le chat avant d'en passer une nouvelle.`);
  }
  if (errors.length) return res.status(400).render('checkout', { title: 'Finaliser la commande', items, subtotal, form, errors });

  try {
    const order = db.tx(() => {
      let reference;
      do { reference = generateReference(); } while (db.prepare('SELECT 1 FROM orders WHERE reference = ?').get(reference));

      const info = db.prepare(`INSERT INTO orders (reference, user_id, delivery_mode, subtotal, total, contact_name, contact_phone,
        delivery_city, delivery_address, delivery_date_wish, notes, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(reference, req.user.id, form.delivery_mode, subtotal, subtotal, form.contact_name, form.contact_phone,
          form.delivery_city || null, form.delivery_address || null, form.delivery_date_wish || null, form.notes || null, req.ip);
      const orderId = info.lastInsertRowid;

      const insItem = db.prepare(`INSERT INTO order_items (order_id, product_id, product_name, unit, unit_price, quantity, line_total)
        VALUES (?, ?, ?, ?, ?, ?, ?)`);
      const decStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock IS NOT NULL AND stock >= ?');
      for (const it of items) {
        if (it.product.stock !== null) {
          const r = decStock.run(it.quantity, it.product.id, it.quantity);
          if (r.changes === 0) {
            const e = new Error(`Stock insuffisant pour « ${it.product.name} ».`);
            e.userFacing = true;
            throw e;
          }
        }
        insItem.run(orderId, it.product.id, it.product.name, it.product.unit, it.product.price, it.quantity, it.lineTotal);
      }
      chat.logEvent(orderId, req.user.id, 'creation', `Commande créée (${formatPrice(subtotal)}) depuis ${req.ip}`);
      return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    });

    const lines = items.map((it) => `• ${it.quantity} ${it.product.unit} × ${it.product.name}`).join('\n');
    chat.postMessage(order, null,
      `Commande ${order.reference} enregistrée.\n${lines}\nSous-total : ${formatPrice(subtotal)}\n\n` +
      `Un membre de notre personnel va vous répondre ici pour confirmer la disponibilité, ` +
      (form.delivery_mode === 'livraison' ? 'le lieu et les frais de livraison' : 'le jour du retrait au dépôt') +
      ` puis les modalités de paiement. Aucun paiement ne vous sera demandé avant cette confirmation.`);
    chat.notifyStaff('order:new', { reference: order.reference, client: req.user.name, total: formatPrice(subtotal) });

    req.session.cart = {};
    req.flash('success', 'Commande enregistrée ! Discutez maintenant avec notre équipe pour finaliser.');
    res.redirect(`/commandes/${order.reference}`);
  } catch (err) {
    if (err.userFacing) {
      return res.status(409).render('checkout', { title: 'Finaliser la commande', items, subtotal, form, errors: [err.message] });
    }
    next(err);
  }
});

// ---------------- Demande de devis (produits « sur devis ») ----------------
router.post('/devis/:slug', requireAuth, orderLimiter, (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE slug = ? AND active = 1 AND on_quote = 1').get(req.params.slug);
  if (!product) {
    req.flash('error', 'Produit introuvable.');
    return res.redirect('/catalogue');
  }
  const back = '/produit/' + product.slug;
  const project = str(req.body.project, 2000);
  const city = str(req.body.delivery_city, 80);
  const phone = str(req.body.contact_phone, 20);
  const errors = [];
  if (isStaff(req.user)) errors.push('Les comptes du personnel ne peuvent pas demander de devis. Utilisez un compte client.');
  if (project.length < 10) errors.push('Décrivez votre projet en quelques mots (10 caractères minimum).');
  if (city.length < 2) errors.push('Indiquez la ville du terrain.');
  if (!isPhone(phone)) errors.push('Téléphone invalide.');
  if (pendingCount(req.user.id) >= config.maxPendingOrders) {
    errors.push(`Vous avez déjà ${config.maxPendingOrders} demande(s) en attente. Finalisez-les dans le chat avant d'en ouvrir une nouvelle.`);
  }
  if (errors.length) {
    req.flash('error', errors.join(' '));
    return res.redirect(back);
  }

  const order = db.tx(() => {
    let reference;
    do { reference = generateReference(); } while (db.prepare('SELECT 1 FROM orders WHERE reference = ?').get(reference));
    const info = db.prepare(`INSERT INTO orders (reference, user_id, is_quote, delivery_mode, subtotal, total, contact_name, contact_phone,
      delivery_city, notes, ip) VALUES (?, ?, 1, 'livraison', 0, 0, ?, ?, ?, ?, ?)`)
      .run(reference, req.user.id, req.user.name, phone, city, project, req.ip);
    const orderId = info.lastInsertRowid;
    db.prepare(`INSERT INTO order_items (order_id, product_id, product_name, unit, unit_price, quantity, line_total)
      VALUES (?, ?, ?, ?, 0, 1, 0)`).run(orderId, product.id, product.name, product.unit);
    chat.logEvent(orderId, req.user.id, 'creation', `Demande de devis « ${product.name} » depuis ${req.ip}`);
    return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  });

  chat.postMessage(order, null,
    `Demande de devis ${order.reference} enregistrée : ${product.name}.\nVille : ${city}\n\nVotre projet :\n${project}\n\n` +
    `Notre équipe va étudier votre demande et vous répondre ici. Vous pouvez dès maintenant envoyer des photos du terrain ou des plans. ` +
    `Le montant du devis apparaîtra dans le récapitulatif ; aucun paiement ne vous sera demandé avant votre accord.`);
  chat.notifyStaff('order:new', { reference: order.reference, client: req.user.name, total: 'Devis' });

  req.flash('success', 'Demande de devis envoyée ! Échangez maintenant avec notre équipe.');
  res.redirect(`/commandes/${order.reference}`);
});

// ---------------- Mes commandes & chat ----------------
router.get('/commandes', requireAuth, (req, res) => {
  const orders = db.prepare(`
    SELECT o.*, (SELECT COUNT(*) FROM messages m WHERE m.order_id = o.id AND m.read_by_client = 0) AS unread
    FROM orders o WHERE o.user_id = ? ORDER BY o.id DESC`).all(req.user.id);
  res.render('orders', { title: 'Mes commandes', orders });
});

function loadOrderForUser(req, res, next) {
  const order = chat.getOrderByRef(req.params.ref);
  if (!order || !chat.canAccessOrder(req.user, order)) {
    const err = new Error('Commande introuvable.');
    err.status = 404;
    return next(err);
  }
  req.order = order;
  next();
}

router.get('/commandes/:ref', requireAuth, loadOrderForUser, (req, res) => {
  const order = req.order;
  if (isStaff(req.user)) return res.redirect(`/admin/commandes/${order.reference}`);
  db.prepare('UPDATE messages SET read_by_client = 1 WHERE order_id = ?').run(order.id);
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
  const review = db.prepare('SELECT * FROM reviews WHERE order_id = ?').get(order.id);
  res.render('chat', {
    title: `Commande ${order.reference}`,
    order, items, review,
    messages: chat.listMessages(order.id),
    closed: CLOSED_STATUSES.includes(order.status),
  });
});

router.post('/commandes/:ref/annuler', requireAuth, loadOrderForUser, (req, res) => {
  const order = req.order;
  if (order.user_id !== req.user.id || !['nouvelle', 'en_discussion'].includes(order.status)) {
    req.flash('error', 'Cette commande ne peut plus être annulée en ligne. Écrivez au personnel dans le chat.');
    return res.redirect(`/commandes/${order.reference}`);
  }
  db.tx(() => {
    db.prepare("UPDATE orders SET status = 'annulee', updated_at = datetime('now') WHERE id = ?").run(order.id);
    restoreStock(order.id);
    chat.logEvent(order.id, req.user.id, 'statut', `${order.status} → annulee (par le client)`);
  });
  chat.postMessage(order, null, 'Le client a annulé cette commande.');
  chat.notifyOrderUpdate(order, { status: 'annulee' });
  req.flash('info', 'Commande annulée.');
  res.redirect(`/commandes/${order.reference}`);
});

// Avis vérifié : uniquement par le client, sur une commande livrée, une seule fois.
router.post('/commandes/:ref/avis', requireAuth, loadOrderForUser, (req, res) => {
  const order = req.order;
  const back = `/commandes/${order.reference}`;
  const rating = parseInt(req.body.rating, 10);
  const comment = str(req.body.comment, 800);
  if (order.user_id !== req.user.id || order.status !== 'livree') {
    req.flash('error', 'Vous pourrez laisser un avis une fois la commande livrée.');
    return res.redirect(back);
  }
  if (!(rating >= 1 && rating <= 5) || comment.length < 10) {
    req.flash('error', 'Choisissez une note et écrivez au moins 10 caractères.');
    return res.redirect(back);
  }
  if (db.prepare('SELECT 1 FROM reviews WHERE order_id = ?').get(order.id)) {
    req.flash('info', 'Vous avez déjà laissé un avis pour cette commande.');
    return res.redirect(back);
  }
  db.prepare('INSERT INTO reviews (order_id, user_id, rating, comment, city) VALUES (?, ?, ?, ?, ?)')
    .run(order.id, req.user.id, rating, comment, order.delivery_city || null);
  chat.logEvent(order.id, req.user.id, 'avis', `Avis ${rating}/5`);
  req.flash('success', 'Merci pour votre avis !');
  res.redirect(back);
});

function restoreStock(orderId) {
  const items = db.prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?').all(orderId);
  const inc = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ? AND stock IS NOT NULL');
  for (const it of items) if (it.product_id) inc.run(it.quantity, it.product_id);
}

// Envoi d'une photo dans le chat (ex. : photo du lieu de livraison).
const attachLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false });
router.post('/commandes/:ref/piece-jointe', requireAuth, attachLimiter, (req, res, next) => {
  chatUpload.single('file')(req, res, (err) => {
    if (err) return res.status(err.status || 400).json({ error: err.status === 400 ? err.message : 'Fichier refusé (5 Mo max).' });
    next();
  });
}, csrfCheck, loadOrderForUser, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Aucun fichier.' });
  if (!validateUploaded(req.file)) return res.status(400).json({ error: 'Le fichier n\'est pas une image valide.' });
  if (CLOSED_STATUSES.includes(req.order.status)) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: 'Cette discussion est clôturée.' });
  }
  const msg = chat.postMessage(req.order, req.user, str(req.body.caption, 500), req.file.filename);
  res.json({ ok: true, message: msg });
});

// Les photos du chat ne sont visibles que par le client concerné et le personnel.
router.get('/fichiers/chat/:name', requireAuth, (req, res, next) => {
  const name = req.params.name;
  if (!/^[a-f0-9]{32}\.(jpg|png|webp)$/.test(name)) return next();
  const row = db.prepare('SELECT o.* FROM messages m JOIN orders o ON o.id = m.order_id WHERE m.attachment = ?').get(name);
  if (!row || !chat.canAccessOrder(req.user, row)) return next();
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(config.chatUploads, name));
});

module.exports = router;
module.exports.restoreStock = restoreStock;
