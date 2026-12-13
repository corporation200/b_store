const fs = require('fs');
const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const config = require('../config');
const chat = require('../chat');
const { requireStaff, requireAdmin, csrfCheck } = require('../middleware');
const { productUpload, validateUploaded } = require('../uploads');
const { restoreStock } = require('./shop');
const sec = require('../security');
const {
  ORDER_STATUSES, PAYMENT_STATUSES, CLOSED_STATUSES, formatPrice, isBundledImage, parsePrice, slugify, str, isEmail, isPhone, toDate,
} = require('../utils');

const router = express.Router();
router.use(requireStaff);

// ---------------- Tableau de bord ----------------
router.get('/', (req, res) => {
  const count = (sql, ...p) => db.prepare(sql).get(...p).n;
  const stats = {
    nouvelles: count("SELECT COUNT(*) AS n FROM orders WHERE status = 'nouvelle'"),
    discussion: count("SELECT COUNT(*) AS n FROM orders WHERE status = 'en_discussion'"),
    aLivrer: count("SELECT COUNT(*) AS n FROM orders WHERE status IN ('confirmee','en_livraison')"),
    clients: count("SELECT COUNT(*) AS n FROM users WHERE role = 'client'"),
    ventesMois: db.prepare(`SELECT COALESCE(SUM(total),0) AS n FROM orders WHERE payment_status = 'paye'
      AND created_at >= date('now','start of month')`).get().n,
  };
  const waiting = db.prepare(`
    SELECT o.*, u.name AS client_name,
      (SELECT COUNT(*) FROM messages m JOIN users mu ON mu.id = m.sender_id WHERE m.order_id = o.id AND m.read_by_staff = 0 AND mu.role = 'client') AS unread
    FROM orders o JOIN users u ON u.id = o.user_id
    WHERE o.status NOT IN ('livree','annulee')
    ORDER BY unread DESC, o.updated_at DESC LIMIT 15`).all();
  const settings = db.getSettings();
  const missing = [];
  if (!settings.company_phone) missing.push('le téléphone');
  if (!settings.company_email) missing.push('l\'e-mail');
  if (!settings.host_info) missing.push('l\'hébergeur du site');
  if (!settings.mediator_info) missing.push('le médiateur de la consommation');
  res.render('admin/dashboard', { title: 'Tableau de bord', stats, waiting, missing });
});

// ---------------- Commandes ----------------
router.get('/commandes', (req, res) => {
  const status = typeof req.query.statut === 'string' && ORDER_STATUSES[req.query.statut] ? req.query.statut : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  let sql = `SELECT o.*, u.name AS client_name, u.email AS client_email, s.name AS staff_name,
      (SELECT COUNT(*) FROM messages m JOIN users mu ON mu.id = m.sender_id WHERE m.order_id = o.id AND m.read_by_staff = 0 AND mu.role = 'client') AS unread
    FROM orders o JOIN users u ON u.id = o.user_id LEFT JOIN users s ON s.id = o.assigned_staff_id WHERE 1 = 1`;
  const params = [];
  if (status) { sql += ' AND o.status = ?'; params.push(status); }
  if (q) { sql += ' AND (o.reference LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR o.contact_phone LIKE ?)'; params.push(...Array(4).fill(`%${q}%`)); }
  sql += ' ORDER BY o.id DESC LIMIT 200';
  res.render('admin/orders', { title: 'Commandes', orders: db.prepare(sql).all(...params), status, q });
});

/** Indicateurs pour repérer une commande suspecte. */
function riskIndicators(order, client) {
  const flags = [];
  const ageHours = (Date.now() - toDate(client.created_at).getTime()) / 3600000;
  const history = db.prepare(`SELECT
      SUM(status = 'livree') AS livrees, SUM(status = 'annulee') AS annulees, COUNT(*) AS total
    FROM orders WHERE user_id = ? AND id != ?`).get(client.id, order.id);
  const sameIp = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE id != ? AND (register_ip = ? OR last_ip = ? OR register_ip = ?)`)
    .get(client.id, order.ip || '-', order.ip || '-', client.register_ip || '-').n;
  const samePhone = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE id != ? AND replace(phone,' ','') = replace(?,' ','')`)
    .get(client.id, client.phone).n;

  if (ageHours < 24) flags.push({ level: 'warn', text: `Compte créé il y a moins de 24 h (${Math.max(1, Math.round(ageHours))} h).` });
  if (!history.total) flags.push({ level: 'info', text: 'Première commande de ce client.' });
  if (history.livrees) flags.push({ level: 'ok', text: `${history.livrees} commande(s) déjà livrée(s) : client connu.` });
  if (history.annulees >= 2) flags.push({ level: 'danger', text: `${history.annulees} commandes annulées par le passé.` });
  if (sameIp) flags.push({ level: 'warn', text: `${sameIp} autre(s) compte(s) utilisant la même adresse IP.` });
  if (samePhone) flags.push({ level: 'warn', text: `${samePhone} autre(s) compte(s) avec le même numéro de téléphone.` });
  if (order.contact_phone.replace(/\D/g, '') !== client.phone.replace(/\D/g, '')) {
    flags.push({ level: 'info', text: 'Le téléphone de la commande diffère de celui du compte.' });
  }
  if (order.payment_status !== 'paye') {
    flags.push({ level: 'warn', text: 'Paiement non vérifié : ne pas livrer avant d\'avoir constaté la réception des fonds sur le compte de l\'entreprise (sauf paiement à la livraison convenu).' });
  }
  return flags;
}

function loadOrder(req, res, next) {
  const order = chat.getOrderByRef(req.params.ref);
  if (!order) { const e = new Error('Commande introuvable.'); e.status = 404; return next(e); }
  req.order = order;
  next();
}

router.get('/commandes/:ref', loadOrder, (req, res) => {
  const order = req.order;
  db.prepare(`UPDATE messages SET read_by_staff = 1 WHERE order_id = ?`).run(order.id);
  const client = db.prepare('SELECT * FROM users WHERE id = ?').get(order.user_id);
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
  const events = db.prepare(`SELECT e.*, u.name AS actor_name FROM order_events e LEFT JOIN users u ON u.id = e.actor_id
    WHERE e.order_id = ? ORDER BY e.id DESC`).all(order.id);
  const staffName = order.assigned_staff_id ? db.prepare('SELECT name FROM users WHERE id = ?').get(order.assigned_staff_id)?.name : null;
  res.render('admin/order', {
    title: `Commande ${order.reference}`,
    order, client, items, events, staffName,
    messages: chat.listMessages(order.id),
    risks: riskIndicators(order, client),
    closed: CLOSED_STATUSES.includes(order.status),
  });
});

router.post('/commandes/:ref/statut', loadOrder, (req, res) => {
  const order = req.order;
  const status = req.body.status;
  const back = `/admin/commandes/${order.reference}`;
  if (!ORDER_STATUSES[status] || status === order.status) return res.redirect(back);

  // Garde-fou anti-arnaque : pas de livraison sans paiement vérifié, sauf confirmation explicite.
  if (['en_livraison', 'livree'].includes(status) && order.payment_status !== 'paye' && !req.body.force) {
    req.flash('error', 'Paiement non vérifié. Cochez « Livrer sans paiement préalable » si un paiement à la livraison a été convenu.');
    return res.redirect(back);
  }
  if (order.status === 'annulee') {
    req.flash('error', 'Une commande annulée ne peut pas être réactivée. Demandez au client de recommander.');
    return res.redirect(back);
  }

  db.tx(() => {
    db.prepare("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, order.id);
    if (status === 'annulee') restoreStock(order.id);
    chat.logEvent(order.id, req.user.id, 'statut',
      `${order.status} → ${status}${req.body.force && order.payment_status !== 'paye' ? ' (sans paiement préalable, confirmé)' : ''}`);
  });
  chat.postMessage(order, null, `Statut de la commande : ${ORDER_STATUSES[status]}.`);
  chat.notifyOrderUpdate(order, { status, statusLabel: ORDER_STATUSES[status] });
  req.flash('success', 'Statut mis à jour.');
  res.redirect(back);
});

router.post('/commandes/:ref/paiement', loadOrder, (req, res) => {
  const order = req.order;
  const ps = req.body.payment_status;
  const back = `/admin/commandes/${order.reference}`;
  if (!PAYMENT_STATUSES[ps] || ps === order.payment_status) return res.redirect(back);
  if (ps === 'paye' && !req.body.verified) {
    req.flash('error', 'Cochez la case confirmant que vous avez vérifié la réception des fonds (relevé bancaire / caisse). Une capture d\'écran envoyée par le client ne suffit pas.');
    return res.redirect(back);
  }
  db.prepare("UPDATE orders SET payment_status = ?, updated_at = datetime('now') WHERE id = ?").run(ps, order.id);
  chat.logEvent(order.id, req.user.id, 'paiement', `${order.payment_status} → ${ps}`);
  chat.postMessage(order, null, `Paiement : ${PAYMENT_STATUSES[ps]}.`);
  chat.notifyOrderUpdate(order, { paymentStatus: ps, paymentLabel: PAYMENT_STATUSES[ps] });
  req.flash('success', 'Statut de paiement mis à jour.');
  res.redirect(back);
});

router.post('/commandes/:ref/frais', loadOrder, (req, res) => {
  const order = req.order;
  const back = `/admin/commandes/${order.reference}`;
  const fee = parsePrice(req.body.delivery_fee);
  if (fee === null) { req.flash('error', 'Montant invalide.'); return res.redirect(back); }
  if (order.payment_status === 'paye') { req.flash('error', 'Commande déjà payée : montant verrouillé.'); return res.redirect(back); }
  const total = order.subtotal + fee;
  db.prepare("UPDATE orders SET delivery_fee = ?, total = ?, updated_at = datetime('now') WHERE id = ?").run(fee, total, order.id);
  chat.logEvent(order.id, req.user.id, 'frais', `Frais de livraison : ${formatPrice(fee)}, total ${formatPrice(total)}`);
  chat.postMessage(order, null, `Frais de livraison fixés à ${formatPrice(fee)}.\nMontant total à régler : ${formatPrice(total)}.`);
  chat.notifyOrderUpdate(order, { deliveryFee: formatPrice(fee), total: formatPrice(total) });
  req.flash('success', 'Frais de livraison enregistrés.');
  res.redirect(back);
});

// Montant d'un devis (commande issue d'un produit « sur devis »).
router.post('/commandes/:ref/devis', loadOrder, (req, res) => {
  const order = req.order;
  const back = `/admin/commandes/${order.reference}`;
  if (!order.is_quote) return res.redirect(back);
  const amount = parsePrice(req.body.quote_amount);
  if (amount === null || amount <= 0) { req.flash('error', 'Montant du devis invalide.'); return res.redirect(back); }
  if (order.payment_status === 'paye') { req.flash('error', 'Devis déjà payé : montant verrouillé.'); return res.redirect(back); }
  if (CLOSED_STATUSES.includes(order.status)) { req.flash('error', 'Demande clôturée.'); return res.redirect(back); }
  const detail = str(req.body.quote_detail, 2000);
  const total = amount + order.delivery_fee;
  db.tx(() => {
    db.prepare("UPDATE orders SET subtotal = ?, total = ?, updated_at = datetime('now') WHERE id = ?").run(amount, total, order.id);
    db.prepare('UPDATE order_items SET unit_price = ?, line_total = ? * quantity WHERE order_id = ?').run(amount, amount, order.id);
    chat.logEvent(order.id, req.user.id, 'devis', `Devis : ${formatPrice(amount)}, total ${formatPrice(total)}`);
  });
  chat.postMessage(order, null,
    `Devis officiel : ${formatPrice(amount)} TTC.` + (detail ? `\n\nDétail :\n${detail}` : '') +
    `\n\nMontant total à régler : ${formatPrice(total)}. Répondez ici pour accepter le devis ou poser vos questions.`);
  chat.notifyOrderUpdate(order, { total: formatPrice(total) });
  req.flash('success', 'Devis envoyé au client.');
  res.redirect(back);
});

router.post('/commandes/:ref/livraison', loadOrder, (req, res) => {
  const order = req.order;
  const city = str(req.body.delivery_city, 80);
  const address = str(req.body.delivery_address, 300);
  const date = str(req.body.delivery_date_wish, 20);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) { req.flash('error', 'Date invalide.'); return res.redirect(`/admin/commandes/${order.reference}`); }
  db.prepare("UPDATE orders SET delivery_city = ?, delivery_address = ?, delivery_date_wish = ?, updated_at = datetime('now') WHERE id = ?")
    .run(city || null, address || null, date || null, order.id);
  chat.logEvent(order.id, req.user.id, 'livraison', `Lieu : ${city} ${address}, date : ${date || 'à définir'}`);
  chat.postMessage(order, null, `Livraison confirmée :\nLieu : ${[address, city].filter(Boolean).join(', ') || 'à préciser'}\nDate : ${date ? date.split('-').reverse().join('/') : 'à définir'}`);
  req.flash('success', 'Informations de livraison enregistrées.');
  res.redirect(`/admin/commandes/${order.reference}`);
});

router.post('/commandes/:ref/assigner', loadOrder, (req, res) => {
  db.prepare('UPDATE orders SET assigned_staff_id = ? WHERE id = ?').run(req.user.id, req.order.id);
  chat.logEvent(req.order.id, req.user.id, 'assignation', `Prise en charge par ${req.user.name}`);
  chat.postMessage(req.order, null, `${req.user.name} (personnel vérifié) prend en charge votre commande.`);
  res.redirect(`/admin/commandes/${req.order.reference}`);
});

router.post('/commandes/:ref/instructions-paiement', loadOrder, (req, res) => {
  const order = chat.getOrderByRef(req.params.ref);
  const s = db.getSettings();
  chat.postMessage(order, null,
    `Modalités de paiement officielles. Référence à indiquer : ${order.reference}\nMontant : ${formatPrice(order.total)}\n\n${s.payment_instructions}`);
  chat.logEvent(order.id, req.user.id, 'paiement', 'Instructions de paiement officielles envoyées');
  res.redirect(`/admin/commandes/${order.reference}`);
});

// ---------------- Produits ----------------
router.get('/produits', (req, res) => {
  const products = db.prepare(`SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id
    ORDER BY p.active DESC, c.sort, p.name`).all();
  res.render('admin/products', { title: 'Produits', products });
});

function productForm(res, product, errors = [], status = 200) {
  res.status(status).render('admin/product-form', {
    title: product.id ? 'Modifier le produit' : 'Nouveau produit',
    product, errors,
    categories: db.prepare('SELECT * FROM categories ORDER BY sort, name').all(),
  });
}

router.get('/produits/nouveau', (req, res) => {
  productForm(res, { unit: 'pièce', min_qty: 1, active: 1, featured: 0, price: 0, stock: null });
});

router.get('/produits/:id/modifier', (req, res, next) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(req.params.id));
  if (!product) return next();
  productForm(res, product);
});

function uploadProductImage(req, res, next) {
  productUpload.single('image')(req, res, (err) => {
    if (err) { err.status = err.status || 400; return next(err); }
    next();
  });
}

function saveProduct(req, res, next) {
  const id = req.params.id ? Number(req.params.id) : null;
  const existing = id ? db.prepare('SELECT * FROM products WHERE id = ?').get(id) : null;
  if (id && !existing) return next();

  const p = {
    id,
    name: str(req.body.name, 120),
    description: str(req.body.description, 3000),
    category_id: Number(req.body.category_id) || null,
    unit: str(req.body.unit, 20) || 'pièce',
    price: parsePrice(req.body.price),
    stock: req.body.stock === '' || req.body.stock === undefined ? null : parseInt(req.body.stock, 10),
    min_qty: parseInt(req.body.min_qty, 10) || 1,
    active: req.body.active ? 1 : 0,
    featured: req.body.featured ? 1 : 0,
    on_quote: req.body.on_quote ? 1 : 0,
    image: existing ? existing.image : null,
  };
  if (p.on_quote && (req.body.price === '' || req.body.price === undefined)) p.price = 0;
  const errors = [];
  if (p.name.length < 2) errors.push('Nom requis.');
  if (p.price === null) errors.push('Prix invalide.');
  if (p.stock !== null && (!Number.isInteger(p.stock) || p.stock < 0)) errors.push('Stock invalide (laisser vide = sur commande).');
  if (p.min_qty < 1) errors.push('Quantité minimale invalide.');
  if (req.file && !validateUploaded(req.file)) errors.push('Image invalide.');
  if (errors.length) {
    if (req.file) fs.unlink(req.file.path, () => {});
    return productForm(res, { ...p, price: p.price ?? 0 }, errors, 400);
  }

  if (req.file) {
    if (existing && existing.image && !isBundledImage(existing.image)) fs.unlink(path.join(config.productUploads, existing.image), () => {});
    p.image = req.file.filename;
  }
  if (req.body.remove_image && !req.file && p.image) {
    if (!isBundledImage(p.image)) fs.unlink(path.join(config.productUploads, p.image), () => {});
    p.image = null;
  }

  let slug = slugify(p.name);
  const clash = db.prepare('SELECT id FROM products WHERE slug = ? AND id != ?');
  for (let i = 2; clash.get(slug, id || 0); i++) slug = `${slugify(p.name)}-${i}`;

  if (existing) {
    db.prepare(`UPDATE products SET name=?, slug=?, description=?, category_id=?, unit=?, price=?, stock=?, min_qty=?, active=?, featured=?, on_quote=?, image=? WHERE id=?`)
      .run(p.name, slug, p.description, p.category_id, p.unit, p.price, p.stock, p.min_qty, p.active, p.featured, p.on_quote, p.image, id);
  } else {
    db.prepare(`INSERT INTO products (name, slug, description, category_id, unit, price, stock, min_qty, active, featured, on_quote, image)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(p.name, slug, p.description, p.category_id, p.unit, p.price, p.stock, p.min_qty, p.active, p.featured, p.on_quote, p.image);
  }
  const changes = existing && existing.price !== p.price ? `, prix ${formatPrice(existing.price)} → ${formatPrice(p.price)}` : '';
  sec.logEvent(req, 'product_saved', { detail: `${p.name}${existing ? '' : ' (nouveau)'}${changes}` });
  req.flash('success', 'Produit enregistré.');
  res.redirect('/admin/produits');
}

// Modification rapide des prix et des stocks depuis la liste des produits.
router.post('/produits/tarifs', (req, res) => {
  const all = db.prepare('SELECT id, name, price, stock, on_quote FROM products').all();
  const upd = db.prepare('UPDATE products SET price = ?, stock = ? WHERE id = ?');
  const errors = [];
  const changed = [];
  db.tx(() => {
    for (const prod of all) {
      const rawPrice = req.body['price_' + prod.id];
      const rawStock = req.body['stock_' + prod.id];
      if (rawPrice === undefined && rawStock === undefined) continue;
      let price = prod.price;
      if (!prod.on_quote && typeof rawPrice === 'string') {
        price = parsePrice(rawPrice);
        if (price === null) { errors.push(`Prix invalide pour « ${prod.name} ».`); continue; }
      }
      let stock = prod.stock;
      if (typeof rawStock === 'string') {
        stock = rawStock.trim() === '' ? null : Number(rawStock);
        if (stock !== null && (!Number.isInteger(stock) || stock < 0)) { errors.push(`Stock invalide pour « ${prod.name} ».`); continue; }
      }
      if (price !== prod.price || stock !== prod.stock) {
        upd.run(price, stock, prod.id);
        changed.push(prod.price !== price ? `${prod.name} : ${formatPrice(prod.price)} → ${formatPrice(price)}` : `${prod.name} : stock ${prod.stock ?? '-'} → ${stock ?? '-'}`);
      }
    }
  });
  if (changed.length) sec.logEvent(req, 'product_saved', { detail: 'Modification rapide : ' + changed.join(' ; ') });
  errors.forEach((e) => req.flash('error', e));
  req.flash(changed.length ? 'success' : 'info', changed.length ? `${changed.length} produit(s) mis à jour.` : 'Aucun changement.');
  res.redirect('/admin/produits');
});

router.post('/produits', uploadProductImage, csrfCheck, saveProduct);
router.post('/produits/:id', uploadProductImage, csrfCheck, saveProduct);

router.post('/produits/:id/supprimer', (req, res) => {
  const id = Number(req.params.id);
  const used = db.prepare('SELECT 1 FROM order_items WHERE product_id = ? LIMIT 1').get(id);
  if (used) {
    db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(id);
    sec.logEvent(req, 'product_deleted', { detail: `Produit n°${id} masqué` });
    req.flash('info', 'Produit présent dans des commandes : il a été masqué au lieu d\'être supprimé.');
  } else {
    const p = db.prepare('SELECT image FROM products WHERE id = ?').get(id);
    if (p && p.image && !isBundledImage(p.image)) fs.unlink(path.join(config.productUploads, p.image), () => {});
    db.prepare('DELETE FROM products WHERE id = ?').run(id);
    sec.logEvent(req, 'product_deleted', { detail: `Produit n°${id} supprimé` });
    req.flash('success', 'Produit supprimé.');
  }
  res.redirect('/admin/produits');
});

// ---------------- Catégories ----------------
router.get('/categories', (req, res) => {
  const categories = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS nb FROM categories c ORDER BY sort, name`).all();
  res.render('admin/categories', { title: 'Catégories', categories });
});

router.post('/categories', (req, res) => {
  const name = str(req.body.name, 80);
  if (name.length < 2) { req.flash('error', 'Nom requis.'); return res.redirect('/admin/categories'); }
  let slug = slugify(name);
  for (let i = 2; db.prepare('SELECT 1 FROM categories WHERE slug = ?').get(slug); i++) slug = `${slugify(name)}-${i}`;
  db.prepare('INSERT INTO categories (name, slug, description, sort) VALUES (?, ?, ?, ?)')
    .run(name, slug, str(req.body.description, 300), parseInt(req.body.sort, 10) || 0);
  req.flash('success', 'Catégorie ajoutée.');
  res.redirect('/admin/categories');
});

router.post('/categories/:id/modifier', (req, res) => {
  const name = str(req.body.name, 80);
  if (name.length >= 2) {
    db.prepare('UPDATE categories SET name = ?, description = ?, sort = ? WHERE id = ?')
      .run(name, str(req.body.description, 300), parseInt(req.body.sort, 10) || 0, Number(req.params.id));
    req.flash('success', 'Catégorie modifiée.');
  }
  res.redirect('/admin/categories');
});

router.post('/categories/:id/supprimer', (req, res) => {
  db.prepare('DELETE FROM categories WHERE id = ?').run(Number(req.params.id));
  req.flash('success', 'Catégorie supprimée (ses produits restent, sans catégorie).');
  res.redirect('/admin/categories');
});

// ---------------- Avis clients ----------------
router.get('/avis', (req, res) => {
  const reviews = db.prepare(`SELECT r.*, u.name AS client_name, o.reference FROM reviews r
    JOIN users u ON u.id = r.user_id JOIN orders o ON o.id = r.order_id ORDER BY r.id DESC`).all();
  res.render('admin/reviews', { title: 'Avis clients', reviews });
});

router.post('/avis/:id/visibilite', (req, res) => {
  db.prepare('UPDATE reviews SET visible = 1 - visible WHERE id = ?').run(Number(req.params.id));
  req.flash('success', 'Visibilité de l\'avis modifiée.');
  res.redirect('/admin/avis');
});

// ---------------- Utilisateurs (admin) ----------------
router.get('/utilisateurs', requireAdmin, (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  let sql = `SELECT u.*, (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) AS nb_orders FROM users u`;
  const params = [];
  if (q) { sql += ' WHERE u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += " ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'staff' THEN 1 ELSE 2 END, u.id DESC LIMIT 300";
  res.render('admin/users', { title: 'Utilisateurs', users: db.prepare(sql).all(...params), q });
});

router.post('/utilisateurs/personnel', requireAdmin, async (req, res, next) => {
  const name = str(req.body.name, 80);
  const email = str(req.body.email, 254).toLowerCase();
  const phone = str(req.body.phone, 20);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const role = req.body.role === 'admin' ? 'admin' : 'staff';
  const weak = sec.passwordProblem(password, { email, name, minLength: 10 });
  if (name.length < 2 || !isEmail(email) || !isPhone(phone) || weak) {
    req.flash('error', weak ? `Mot de passe refusé : ${weak} (10 caractères minimum pour le personnel)` : 'Champs invalides : vérifiez le nom, l\'e-mail et le téléphone.');
    return res.redirect('/admin/utilisateurs');
  }
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    req.flash('error', 'Cet e-mail est déjà utilisé.');
    return res.redirect('/admin/utilisateurs');
  }
  try {
    db.prepare('INSERT INTO users (name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?)')
      .run(name, email, phone, await bcrypt.hash(password, 12), role);
    sec.logEvent(req, 'staff_created', { email, detail: role });
    req.flash('success', `Compte ${role === 'admin' ? 'administrateur' : 'personnel'} créé pour ${name}.`);
    res.redirect('/admin/utilisateurs');
  } catch (err) { next(err); }
});

router.post('/utilisateurs/:id/role', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const role = ['client', 'staff', 'admin'].includes(req.body.role) ? req.body.role : null;
  if (!role || id === req.user.id) { req.flash('error', 'Modification impossible.'); return res.redirect('/admin/utilisateurs'); }
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  sec.revokeSessions(id); // le compte doit se reconnecter avec ses nouveaux droits
  sec.logEvent(req, 'role_changed', { detail: `Utilisateur n°${id} → ${role}` });
  req.flash('success', 'Rôle modifié.');
  res.redirect('/admin/utilisateurs');
});

router.post('/utilisateurs/:id/bloquer', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) { req.flash('error', 'Vous ne pouvez pas vous bloquer vous-même.'); return res.redirect('/admin/utilisateurs'); }
  const u = db.prepare('SELECT blocked FROM users WHERE id = ?').get(id);
  if (u) {
    db.prepare('UPDATE users SET blocked = ?, blocked_reason = ? WHERE id = ?').run(u.blocked ? 0 : 1, u.blocked ? null : str(req.body.reason, 200), id);
    if (!u.blocked) sec.revokeSessions(id);
    sec.logEvent(req, 'user_blocked', { detail: `Utilisateur n°${id} ${u.blocked ? 'débloqué' : 'bloqué'}` });
    req.flash('success', u.blocked ? 'Compte débloqué.' : 'Compte bloqué et déconnecté.');
  }
  res.redirect('/admin/utilisateurs');
});

// ---------------- Paramètres (admin) ----------------
const SETTING_KEYS = ['company_phone', 'company_email', 'company_address', 'opening_hours', 'delivery_zones', 'payment_instructions', 'security_notice',
  'legal_name', 'legal_form', 'legal_rcs', 'legal_siret', 'legal_director', 'host_info', 'mediator_info'];

router.get('/parametres', requireAdmin, (req, res) => {
  res.render('admin/settings', { title: 'Paramètres' });
});

const SETTING_LABELS = {
  company_phone: 'téléphone', company_email: 'e-mail', company_address: 'adresse', opening_hours: 'horaires', delivery_zones: 'zones de livraison',
  payment_instructions: 'modalités de paiement', security_notice: 'bandeau de sécurité', legal_name: 'dénomination', legal_form: 'forme juridique',
  legal_rcs: 'RCS', legal_siret: 'SIRET', legal_director: 'directeur de publication', host_info: 'hébergeur', mediator_info: 'médiateur',
};

router.post('/parametres', requireAdmin, (req, res) => {
  const values = {};
  for (const key of SETTING_KEYS) {
    if (typeof req.body[key] === 'string') values[key] = req.body[key].trim().slice(0, 4000);
  }
  const errors = [];
  if (values.company_phone && !isPhone(values.company_phone)) errors.push('Numéro de téléphone invalide (exemple : 06 12 34 56 78 ou +33 6 12 34 56 78).');
  if (values.company_email && !isEmail(values.company_email)) errors.push('Adresse e-mail invalide (exemple : contact@gmail.com).');
  if (errors.length) {
    return res.status(400).render('admin/settings', { title: 'Paramètres', errors, settings: { ...res.locals.settings, ...values } });
  }
  const before = db.getSettings();
  const changed = [];
  for (const [key, value] of Object.entries(values)) {
    if (before[key] !== value) { db.setSetting(key, value); changed.push(SETTING_LABELS[key] || key); }
  }
  if (changed.length) sec.logEvent(req, 'settings_changed', { detail: changed.join(', ') });
  req.flash('success', changed.length ? 'Paramètres enregistrés : ils sont déjà visibles sur le site.' : 'Aucun changement.');
  res.redirect('/admin/parametres');
});

// ---------------- Journal de sécurité (admin) ----------------
router.get('/securite', requireAdmin, (req, res) => {
  const type = typeof req.query.type === 'string' && sec.EVENT_LABELS[req.query.type] ? req.query.type : '';
  const events = db.prepare(`SELECT e.*, u.name AS user_name, u.role AS user_role FROM security_events e
    LEFT JOIN users u ON u.id = e.user_id ${type ? 'WHERE e.type = ?' : ''} ORDER BY e.id DESC LIMIT 300`).all(...(type ? [type] : []));
  const locked = db.prepare('SELECT id, name, email, locked_until FROM users WHERE locked_until > ? ORDER BY locked_until DESC').all(Date.now());
  const count = (sql) => db.prepare(sql).get().n;
  const stats = {
    failed24: count("SELECT COUNT(*) AS n FROM security_events WHERE type = 'login_failed' AND created_at > datetime('now','-1 day')"),
    locked24: count("SELECT COUNT(*) AS n FROM security_events WHERE type = 'login_locked' AND created_at > datetime('now','-1 day')"),
    staffSessions: count(`SELECT COUNT(*) AS n FROM sessions s JOIN users u ON u.id = json_extract(s.sess, '$.userId')
      WHERE u.role IN ('staff','admin') AND s.expires > ${Date.now()}`),
  };
  res.render('admin/security', { title: 'Sécurité', events, locked, stats, type, labels: sec.EVENT_LABELS });
});

router.post('/securite/:id/deverrouiller', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  db.prepare('UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE id = ?').run(id);
  sec.logEvent(req, 'user_blocked', { detail: `Utilisateur n°${id} déverrouillé manuellement` });
  req.flash('success', 'Compte déverrouillé.');
  res.redirect('/admin/securite');
});

// Déconnecte tous les comptes du personnel (sauf soi-même) : en cas de doute sur un poste ou un téléphone perdu.
router.post('/securite/deconnecter-personnel', requireAdmin, (req, res) => {
  db.prepare(`DELETE FROM sessions WHERE sid != ? AND json_extract(sess, '$.userId') IN (SELECT id FROM users WHERE role IN ('staff','admin'))`)
    .run(req.sessionID);
  sec.logEvent(req, 'logout', { detail: 'Déconnexion forcée de tout le personnel' });
  req.flash('success', 'Tous les autres comptes du personnel ont été déconnectés.');
  res.redirect('/admin/securite');
});

module.exports = router;
