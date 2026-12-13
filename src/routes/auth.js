const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { requireAuth, safeNext } = require('../middleware');
const { isEmail, isPhone, str } = require('../utils');
const sec = require('../security');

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
    req.session.lastSeen = Date.now();
    if (cart) req.session.cart = cart;
    db.prepare("UPDATE users SET last_login_at = datetime('now'), last_ip = ?, failed_logins = 0, locked_until = NULL WHERE id = ?").run(req.ip, user.id);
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
  const weak = sec.passwordProblem(password, { email: form.email, name: form.name });
  if (weak) errors.push(weak);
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
    sec.logEvent(req, 'register', { userId: info.lastInsertRowid, email: form.email });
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
  const lockedMsg = `Trop de tentatives sur ce compte : réessayez dans ${sec.LOCK_MINUTES} minutes.`;
  // Compte verrouillé : on ne teste même pas le mot de passe.
  if (user && user.locked_until && user.locked_until > Date.now()) {
    await bcrypt.compare(password, DUMMY_HASH);
    sec.logEvent(req, 'login_locked', { userId: user.id, email });
    return res.status(429).render('login', { title: 'Connexion', email, error: lockedMsg, next: nextUrl });
  }
  // Comparaison toujours effectuée pour ne pas révéler l'existence du compte par le temps de réponse.
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) {
    sec.logEvent(req, 'login_failed', { userId: user ? user.id : null, email });
    if (user) {
      const failed = (user.locked_until && user.locked_until <= Date.now() ? 0 : user.failed_logins) + 1;
      const lockUntil = failed >= sec.MAX_FAILED_LOGINS ? Date.now() + sec.LOCK_MINUTES * 60000 : null;
      db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?').run(lockUntil ? 0 : failed, lockUntil, user.id);
      if (lockUntil) {
        sec.logEvent(req, 'login_locked', { userId: user.id, email, detail: `${sec.MAX_FAILED_LOGINS} essais erronés` });
        return res.status(429).render('login', { title: 'Connexion', email, error: lockedMsg, next: nextUrl });
      }
    }
    return res.status(401).render('login', { title: 'Connexion', email, error: 'E-mail ou mot de passe incorrect.', next: nextUrl });
  }
  if (user.blocked) {
    sec.logEvent(req, 'login_blocked', { userId: user.id, email });
    return res.status(403).render('login', { title: 'Connexion', email, error: 'Ce compte est suspendu. Contactez l\'entreprise.', next: nextUrl });
  }
  // Tentatives échouées depuis la dernière connexion réussie : on prévient l'utilisateur.
  const failedSince = db.prepare(`SELECT COUNT(*) AS n FROM security_events WHERE user_id = ? AND type IN ('login_failed','login_locked')
    AND created_at > COALESCE(?, '0')`).get(user.id, user.last_login_at).n;
  loginUser(req, user, (err) => {
    if (err) return next(err);
    sec.logEvent(req, 'login_ok', { userId: user.id, email });
    if (failedSince) req.flash('error', `Attention : ${failedSince} tentative(s) de connexion échouée(s) sur votre compte depuis votre dernière visite. Si ce n'était pas vous, changez votre mot de passe.`);
    req.flash('success', `Bonjour ${user.name} !`);
    const fallback = user.role === 'client' ? '/' : '/admin';
    res.redirect(nextUrl || fallback);
  });
});

router.post('/deconnexion', (req, res, next) => {
  if (req.user) sec.logEvent(req, 'logout');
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
    const weak = sec.passwordProblem(newPassword, { email: req.user.email, name, minLength: req.user.role === 'client' ? 8 : 10 });
    if (weak) errors.push(weak);
    if (!errors.length) newHash = await bcrypt.hash(newPassword, 12);
  }
  if (errors.length) return res.status(400).render('account', { title: 'Mon compte', errors });

  try {
    db.prepare('UPDATE users SET name = ?, phone = ? WHERE id = ?').run(name, phone, req.user.id);
    if (newHash) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, req.user.id);
      // Toutes les autres sessions (autres appareils, éventuel intrus) sont déconnectées.
      sec.revokeSessions(req.user.id, req.sessionID);
      sec.logEvent(req, 'password_changed');
    }
    req.flash('success', newHash ? 'Mot de passe modifié : vos autres appareils ont été déconnectés.' : 'Vos informations ont été mises à jour.');
    res.redirect('/compte');
  } catch (err) { next(err); }
});

module.exports = router;
