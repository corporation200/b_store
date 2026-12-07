/**
 * Création du compte administrateur.
 *  - Au démarrage du serveur : crée l'admin défini par ADMIN_EMAIL / ADMIN_PASSWORD s'il n'existe aucun admin.
 *  - En ligne de commande :  npm run create-admin -- email@exemple.com "MotDePasseSolide" "Nom"
 */
const bcrypt = require('bcryptjs');
const config = require('../src/config');
const db = require('../src/db');

async function createAdmin(email, password, name) {
  email = String(email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('E-mail invalide');
  if (!password || password.length < 10) throw new Error('Mot de passe trop court (10 caractères minimum)');
  const hash = await bcrypt.hash(password, 12);
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    db.prepare("UPDATE users SET role = 'admin', password_hash = ?, blocked = 0 WHERE id = ?").run(hash, existing.id);
    return 'mis à jour';
  }
  db.prepare("INSERT INTO users (name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, 'admin')")
    .run(name || 'Administrateur', email, '0000000000', hash);
  return 'créé';
}

async function ensureAdmin() {
  const hasAdmin = db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get();
  if (hasAdmin) return;
  if (!config.admin.email || !config.admin.password) {
    console.warn('⚠  Aucun administrateur. Définissez ADMIN_EMAIL et ADMIN_PASSWORD dans .env ou lancez : npm run create-admin -- email motdepasse');
    return;
  }
  try {
    const r = await createAdmin(config.admin.email, config.admin.password, config.admin.name);
    console.log(`Administrateur ${config.admin.email} ${r}.`);
  } catch (e) {
    console.error('Impossible de créer l\'administrateur :', e.message);
  }
}

module.exports = { ensureAdmin, createAdmin };

if (require.main === module) {
  const [email, password, name] = process.argv.slice(2);
  if (!email || !password) {
    console.log('Usage : npm run create-admin -- email@exemple.com "MotDePasseSolide" "Nom affiché"');
    process.exit(1);
  }
  createAdmin(email, password, name)
    .then((r) => { console.log(`Administrateur ${email} ${r}.`); process.exit(0); })
    .catch((e) => { console.error('Erreur :', e.message); process.exit(1); });
}
