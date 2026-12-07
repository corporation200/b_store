const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { requireAuth, safeNext } = require('../middleware');
const { isEmail, isPhone, str } = require('../utils');

const router = express.Router();
const DUMMY_HASH = bcrypt.hashSync('mot-de-passe-factice', 12);

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  handler: (req, res) => {
    req.flash('error', 'Trop de tentatives. Réessayez dans 15 minutes.');
    res.redirect(req.originalUrl);
  },
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) => {
    req.flash('error', 'Trop de comptes créés depuis cette connexion. Réessayez plus tard.');
    res.redirect('/inscription');
  },
});

/** Régénère la session à la connexion (évite la fixation de session) en gardant le panier. */
function loginUser(req, user, cb) {
  const cart = req.session.cart;
  req.session.regenerate((err) => {
    if (err) return cb(err);
    req.session.userId = user.id;
    if (cart) req.session.cart = cart;
    db.prepare("UPDATE users SET last_login_at = datetime('now'), last_ip = ? WHERE id = ?").run(req.ip, user.id);
    req.session.save(cb);
  });
}

router.get('/inscription', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('register', { title: 'Créer un compte', form: {}, errors: [], next: safeNext(req.query.next, '') });
});

router.post('/inscription', registerLimiter, async (req, res, next) => {
  const form = {
    name: str(req.body.name, 80),
    email: str(req.body.email, 254).toLowerCase(),
    phone: str(req.body.phone, 20),
  };
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const confirm = typeof req.body.password_confirm === 'string' ? req.body.password_confirm : '';
  const errors = [];

  // Champ piège invisible : rempli uniquement par les robots.
  if (req.body.website) errors.push('Inscription refusée.');
  if (form.name.length < 2) errors.push('Indiquez votre nom complet.');
  if (!isEmail(form.email)) errors.push('Adresse e-mail invalide.');
  if (!isPhone(form.phone)) errors.push('Numéro de téléphone invalide.');
  if (password.length < 8) errors.push('Le mot de passe doit contenir au moins 8 caractères.');
  if (password.length > 128) errors.push('Mot de passe trop long.');
  if (password !== confirm) errors.push('Les deux mots de passe ne correspondent pas.');
  if (!req.body.accept) errors.push('Vous devez accepter les conditions de vente.');
  if (!errors.length && db.prepare('SELECT 1 FROM users WHERE email = ?').get(form.email)) {
    errors.push('Un compte existe déjà avec cette adresse e-mail.');
  }
  const nextUrl = safeNext(req.body.next, '');
  if (errors.length) return res.status(400).render('register', { title: 'Créer un compte', form, errors, next: nextUrl });

  try {
    const hash = await bcrypt.hash(password, 12);
    const info = db.prepare('INSERT INTO users (name, email, phone, password_hash, register_ip, last_ip) VALUES (?, ?, ?, ?, ?, ?)')
      .run(form.name, form.email, form.phone, hash, req.ip, req.ip);
    loginUser(req, { id: info.lastInsertRowid }, (err) => {
      if (err) return next(err);
      req.flash('success', `Bienvenue ${form.name} ! Votre compte est créé.`);
      res.redirect(nextUrl || '/catalogue');
    });
  } catch (err) { next(err); }
});

router.get('/connexion', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { title: 'Connexion', email: '', error: null, next: safeNext(req.query.next, '') });
});

router.post('/connexion', authLimiter, async (req, res, next) => {
  const email = str(req.body.email, 254).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 128) : '';
  const nextUrl = safeNext(req.body.next, '');
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  // Comparaison toujours effectuée pour ne pas révéler l'existence du compte par le temps de réponse.
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) {
    return res.status(401).render('login', { title: 'Connexion', email, error: 'E-mail ou mot de passe incorrect.', next: nextUrl });
  }
  if (user.blocked) {
    return res.status(403).render('login', { title: 'Connexion', email, error: 'Ce compte est suspendu. Contactez l\'entreprise.', next: nextUrl });
  }
  loginUser(req, user, (err) => {
    if (err) return next(err);
    req.flash('success', `Bonjour ${user.name} !`);
    const fallback = user.role === 'client' ? '/' : '/admin';
    res.redirect(nextUrl || fallback);
  });
});

router.post('/deconnexion', (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie('bois.sid');
    res.redirect('/');
  });
});

router.get('/compte', requireAuth, (req, res) => {
  res.render('account', { title: 'Mon compte', errors: [] });
});

router.post('/compte', requireAuth, async (req, res, next) => {
  const name = str(req.body.name, 80);
  const phone = str(req.body.phone, 20);
  const errors = [];
  if (name.length < 2) errors.push('Nom invalide.');
  if (!isPhone(phone)) errors.push('Téléphone invalide.');

  const newPassword = typeof req.body.new_password === 'string' ? req.body.new_password : '';
  let newHash = null;
  if (newPassword) {
    const current = typeof req.body.current_password === 'string' ? req.body.current_password : '';
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!(await bcrypt.compare(current, row.password_hash))) errors.push('Mot de passe actuel incorrect.');
    if (newPassword.length < 8 || newPassword.length > 128) errors.push('Le nouveau mot de passe doit contenir 8 à 128 caractères.');
    if (!errors.length) newHash = await bcrypt.hash(newPassword, 12);
  }
  if (errors.length) return res.status(400).render('account', { title: 'Mon compte', errors });

  try {
    db.prepare('UPDATE users SET name = ?, phone = ? WHERE id = ?').run(name, phone, req.user.id);
    if (newHash) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, req.user.id);
    req.flash('success', 'Vos informations ont été mises à jour.');
    res.redirect('/compte');
  } catch (err) { next(err); }
});

module.exports = router;
