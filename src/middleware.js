const crypto = require('crypto');
const db = require('./db');
const config = require('./config');
const utils = require('./utils');
const sec = require('./security');

const stmtUser = db.prepare('SELECT id, name, email, phone, role, blocked FROM users WHERE id = ?');
const stmtUnreadClient = db.prepare(`
  SELECT COUNT(*) AS n FROM messages m JOIN orders o ON o.id = m.order_id
  WHERE o.user_id = ? AND m.read_by_client = 0 AND (m.sender_id IS NULL OR m.sender_id != ?)`);
const stmtUnreadStaff = db.prepare(`
  SELECT COUNT(*) AS n FROM messages m JOIN users u ON u.id = m.sender_id
  WHERE m.read_by_staff = 0 AND u.role = 'client'`);

function isStaff(user) {
  return !!user && (user.role === 'staff' || user.role === 'admin');
}

/** Charge l'utilisateur, prépare les variables communes aux vues, gère les messages flash. */
function locals(req, res, next) {
  req.flash = (type, message) => {
    req.session.flash = req.session.flash || [];
    req.session.flash.push({ type, message });
  };

  let user = null;
  if (req.session.userId) {
    user = stmtUser.get(req.session.userId) || null;
    if (!user || user.blocked) {
      delete req.session.userId;
      if (user && user.blocked) req.flash('error', 'Votre compte a été suspendu. Contactez l\'entreprise.');
      user = null;
    }
  }
  // Personnel : déconnexion automatique après une longue inactivité (poste partagé, téléphone perdu…).
  if (user && isStaff(user) && req.session.lastSeen && Date.now() - req.session.lastSeen > sec.STAFF_IDLE_MS) {
    sec.logEvent(req, 'idle_logout', { userId: user.id });
    delete req.session.userId;
    req.flash('info', 'Vous avez été déconnecté après 2 heures d\'inactivité. Reconnectez-vous.');
    user = null;
  }
  if (user) {
    req.session.lastSeen = Date.now();
    // Pages personnelles : jamais conservées dans le cache du navigateur ou d'un proxy.
    res.set('Cache-Control', 'no-store');
  }
  req.user = user;

  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');

  const cart = req.session.cart || {};
  res.locals.user = user;
  res.locals.isStaff = isStaff(user);
  res.locals.csrfToken = req.session.csrf;
  res.locals.cartCount = Object.values(cart).reduce((a, b) => a + b, 0);
  res.locals.siteName = config.siteName;
  res.locals.currency = config.currency;
  res.locals.currentPath = req.path;
  res.locals.flash = req.session.flash || [];
  req.session.flash = [];
  res.locals.u = utils;
  res.locals.settings = db.getSettings();
  res.locals.unread = 0;
  if (user) {
    res.locals.unread = isStaff(user) ? stmtUnreadStaff.get().n : stmtUnreadClient.get(user.id, user.id).n;
  }
  next();
}

/** Protection CSRF : jeton de session à renvoyer dans chaque formulaire / requête POST. */
function csrfCheck(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const token = (req.body && req.body._csrf) || req.get('x-csrf-token');
  const expected = req.session && req.session.csrf;
  if (
    !token || !expected || typeof token !== 'string' || token.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))
  ) {
    sec.logEvent(req, 'csrf_rejected', { userId: req.session && req.session.userId, detail: `${req.method} ${req.originalUrl}`.slice(0, 200) });
    const err = new Error('Jeton de sécurité invalide. Rechargez la page et réessayez.');
    err.status = 403;
    return next(err);
  }
  next();
}

/** CSRF global sauf pour les envois de fichiers (vérifiés après multer). */
function csrfUnlessMultipart(req, res, next) {
  if (req.is('multipart/form-data')) return next();
  return csrfCheck(req, res, next);
}

function requireAuth(req, res, next) {
  if (!req.user) {
    req.flash('info', 'Connectez-vous ou créez un compte pour continuer.');
    return res.redirect('/connexion?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}

function requireStaff(req, res, next) {
  if (!req.user) return res.redirect('/connexion?next=' + encodeURIComponent(req.originalUrl));
  if (!isStaff(req.user)) {
    const err = new Error('Accès réservé au personnel.');
    err.status = 403;
    return next(err);
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    const err = new Error('Accès réservé à l\'administrateur.');
    err.status = 403;
    return next(err);
  }
  next();
}

/** Lien de retour sûr (uniquement chemins internes). */
function safeNext(value, fallback = '/') {
  if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return value;
  return fallback;
}

module.exports = { locals, csrfCheck, csrfUnlessMultipart, requireAuth, requireStaff, requireAdmin, isStaff, safeNext };
