const db = require('./db');

/** Nombre d'échecs de connexion avant verrouillage du compte, et durée du verrouillage. */
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
/** Déconnexion automatique du personnel après cette durée d'inactivité. */
const STAFF_IDLE_MS = 2 * 3600 * 1000;

const EVENT_LABELS = {
  login_ok: 'Connexion réussie',
  login_failed: 'Mot de passe erroné',
  login_locked: 'Compte verrouillé (trop d\'essais)',
  login_blocked: 'Connexion d\'un compte suspendu',
  logout: 'Déconnexion',
  idle_logout: 'Déconnexion après inactivité',
  register: 'Création de compte',
  password_changed: 'Mot de passe modifié',
  settings_changed: 'Paramètres modifiés',
  product_saved: 'Produit enregistré',
  product_deleted: 'Produit supprimé / masqué',
  staff_created: 'Compte du personnel créé',
  role_changed: 'Rôle modifié',
  user_blocked: 'Compte bloqué / débloqué',
  csrf_rejected: 'Requête refusée (jeton de sécurité)',
};

const stmtLog = db.prepare('INSERT INTO security_events (type, user_id, email, ip, detail) VALUES (?, ?, ?, ?, ?)');
// On ne garde qu'un an d'historique.
db.prepare("DELETE FROM security_events WHERE created_at < datetime('now', '-365 days')").run();

/** Enregistre un événement de sécurité (ne fait jamais échouer la requête). */
function logEvent(req, type, { userId = null, email = null, detail = null } = {}) {
  try {
    const uid = userId ?? (req && req.user ? req.user.id : null);
    const ip = req ? req.ip : null;
    stmtLog.run(type, uid, email ? String(email).slice(0, 254) : null, ip, detail ? String(detail).slice(0, 500) : null);
  } catch (err) {
    console.error('Journal de sécurité :', err.message);
  }
}

// Mots de passe parmi les plus utilisés (fuites publiques) : refusés d'office.
const COMMON = new Set(['123456', '12345678', '123456789', '1234567890', 'azerty', 'azertyuiop', 'azerty123', 'motdepasse', 'motdepasse1',
  'password', 'password1', 'password123', 'qwerty', 'qwerty123', 'soleil', 'doudou', 'loulou', 'marseille', 'bonjour', 'bonjour1',
  'chocolat', 'iloveyou', '000000', '111111', '123123', 'abc123', 'admin', 'admin123', 'boisdechauffage', 'landesforetbois']);

/** Renvoie un message d'erreur si le mot de passe est trop faible, sinon null. */
function passwordProblem(password, { email = '', name = '', minLength = 8 } = {}) {
  if (typeof password !== 'string' || password.length < minLength) return `Le mot de passe doit contenir au moins ${minLength} caractères.`;
  if (password.length > 128) return 'Mot de passe trop long (128 caractères maximum).';
  if (!/[A-Za-zÀ-ÿ]/.test(password) || !/[0-9]/.test(password)) return 'Le mot de passe doit contenir au moins une lettre et un chiffre.';
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || COMMON.has(lower.replace(/[0-9!.?]+$/, ''))) return 'Ce mot de passe est trop courant : choisissez-en un autre.';
  const local = String(email).split('@')[0].toLowerCase();
  if (local.length >= 4 && lower.includes(local)) return 'Le mot de passe ne doit pas contenir votre adresse e-mail.';
  const first = String(name).trim().split(/\s+/)[0].toLowerCase();
  if (first.length >= 4 && lower.includes(first)) return 'Le mot de passe ne doit pas contenir votre nom.';
  return null;
}

/** Déconnecte toutes les sessions d'un utilisateur, sauf éventuellement la session courante. */
function revokeSessions(userId, exceptSid = null) {
  db.prepare("DELETE FROM sessions WHERE json_extract(sess, '$.userId') = ? AND sid != ?").run(userId, exceptSid || '');
}

module.exports = { MAX_FAILED_LOGINS, LOCK_MINUTES, STAFF_IDLE_MS, EVENT_LABELS, logEvent, passwordProblem, revokeSessions };
