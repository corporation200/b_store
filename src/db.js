const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

for (const dir of [config.dataDir, config.productUploads, config.chatUploads]) {
  fs.mkdirSync(dir, { recursive: true });
}

const db = new DatabaseSync(path.join(config.dataDir, 'bois.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'client' CHECK (role IN ('client','staff','admin')),
  blocked INTEGER NOT NULL DEFAULT 0,
  blocked_reason TEXT,
  register_ip TEXT,
  last_ip TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  unit TEXT NOT NULL DEFAULT 'pièce',
  price INTEGER NOT NULL,
  stock INTEGER,
  min_qty INTEGER NOT NULL DEFAULT 1,
  image TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  featured INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'nouvelle',
  payment_status TEXT NOT NULL DEFAULT 'non_paye',
  delivery_mode TEXT NOT NULL DEFAULT 'livraison',
  subtotal INTEGER NOT NULL,
  delivery_fee INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL,
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  delivery_city TEXT,
  delivery_address TEXT,
  delivery_date_wish TEXT,
  notes TEXT,
  assigned_staff_id INTEGER REFERENCES users(id),
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  unit TEXT NOT NULL,
  unit_price INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  line_total INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sender_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user','system')),
  body TEXT NOT NULL DEFAULT '',
  attachment TEXT,
  read_by_client INTEGER NOT NULL DEFAULT 0,
  read_by_staff INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_order ON messages(order_id);

CREATE TABLE IF NOT EXISTS order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL,
  city TEXT,
  visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  sess TEXT NOT NULL,
  expires INTEGER NOT NULL
);
`);

// ---------- Migrations légères ----------
const catCols = db.prepare('PRAGMA table_info(categories)').all().map((c) => c.name);
if (!catCols.includes('image')) db.exec('ALTER TABLE categories ADD COLUMN image TEXT');
// Produits « sur devis » : pas de prix affiché, pas de panier, demande de devis dans le chat.
const prodCols = db.prepare('PRAGMA table_info(products)').all().map((c) => c.name);
if (!prodCols.includes('on_quote')) db.exec('ALTER TABLE products ADD COLUMN on_quote INTEGER NOT NULL DEFAULT 0');
const orderCols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
if (!orderCols.includes('is_quote')) db.exec('ALTER TABLE orders ADD COLUMN is_quote INTEGER NOT NULL DEFAULT 0');

/** Exécute fn dans une transaction. */
db.tx = function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
};

// ---------- Paramètres par défaut ----------
const DEFAULT_SETTINGS = {
  company_phone: '+33 6 00 00 00 00',
  company_email: 'contact@exemple.com',
  company_address: 'Adresse du dépôt à renseigner',
  opening_hours: 'Lundi – Samedi : 8h – 18h',
  delivery_zones: 'Livraison dans un rayon de 50 km autour du dépôt. Les frais sont fixés dans le chat selon la distance et le volume.',
  payment_instructions: "Paiement uniquement par les moyens officiels de l'entreprise :\n- Virement sur le compte au nom de l'entreprise (coordonnées transmises par le personnel ici, dans ce chat)\n- Espèces ou carte au dépôt / à la livraison\n\nNous ne demandons JAMAIS de paiement sur un compte personnel, par carte cadeau ou par crypto-monnaie.",
  security_notice: "Pour votre sécurité : ne communiquez jamais votre mot de passe. Seuls les messages portant le badge « Personnel vérifié » proviennent de notre équipe. Toute la discussion doit rester dans ce chat.",
};
const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(k, v);

// Coordonnées de démonstration : jamais affichées (un site réel ne montre pas de faux numéro).
const PLACEHOLDER_SETTINGS = new Set(['company_phone', 'company_email', 'company_address']
  .map((k) => `${k}=${DEFAULT_SETTINGS[k]}`));
db.getSettings = function getSettings() {
  const out = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    out[row.key] = PLACEHOLDER_SETTINGS.has(`${row.key}=${row.value}`) ? '' : row.value;
  }
  return out;
};
db.setSetting = function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
};

// ---------- Données de démonstration (premier démarrage) ----------
function seed() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM categories').get().n;
  if (count > 0) return;
  const factor = 10 ** config.currencyDecimals;
  const cats = [
    ['Bois de chauffage', 'bois-de-chauffage', 'Bûches sèches de feuillus durs, prêtes à brûler, et petit bois d\'allumage.', 'media:fendeuse'],
    ['Granulés & briquettes', 'granules-briquettes', 'Granulés certifiés DINplus et bûches compressées à haut rendement.', 'media:granules-vrac'],
    ['Bois de construction', 'bois-de-construction', 'Bastaings, chevrons et madriers en épicéa traité classe 2.', 'media:bois-sciage'],
    ['Planches & lambris', 'planches-lambris', 'Planches rabotées et lambris pour vos aménagements.', 'media:planches-bois'],
    ['Poutres & charpente', 'poutres-charpente', 'Poutres massives en chêne et en douglas, au mètre linéaire.', 'media:charpente'],
  ];
  const insCat = db.prepare('INSERT INTO categories (name, slug, description, sort, image) VALUES (?, ?, ?, ?, ?)');
  const ids = {};
  cats.forEach(([name, slug, desc, img], i) => { ids[slug] = insCat.run(name, slug, desc, i, img).lastInsertRowid; });

  // Prix TTC hors livraison, alignés sur le marché français (relevés 2025-2026) — à ajuster à vos tarifs.
  const products = [
    ['bois-de-chauffage', 'Bûches de chêne 50 cm', "Chêne sec, taux d'humidité inférieur à 20 %, fendu et prêt à brûler. Le bois de référence pour la cheminée : flamme longue, braise durable et excellent pouvoir calorifique.", 'stère', 92, null, 1, 1, 'media:chene'],
    ['bois-de-chauffage', 'Bûches de hêtre 33 cm', 'Hêtre sec (< 20 % d\'humidité), belle flamme claire et chaleur rapide. Format 33 cm idéal pour les poêles.', 'stère', 99, null, 1, 1, 'media:hetre'],
    ['bois-de-chauffage', 'Mélange feuillus durs 50 cm', 'Chêne, charme et hêtre secs en mélange. Le meilleur rapport qualité-prix pour se chauffer tout l\'hiver.', 'stère', 85, null, 1, 1, 'media:melange'],
    ['bois-de-chauffage', 'Bûches séchées au four 25 cm', 'Bois séché en séchoir (humidité < 15 %) : allumage immédiat, très peu de fumée, rendement maximal. Format 25 cm pour poêles compacts.', 'stère', 145, null, 1, 1, 'media:four'],
    ['bois-de-chauffage', "Petit bois d'allumage – sac 25 L", "Bois résineux très sec, fendu fin, pour démarrer le feu en quelques secondes sans allume-feu chimique.", 'sac', 6.9, 300, 1, 0, 'media:petit-bois'],
    ['granules-briquettes', 'Granulés de bois DINplus – sac 15 kg', 'Granulés 100 % résineux certifiés DINplus / ENplus A1 : moins de 0,7 % de cendres, humidité < 10 %. Minimum 5 sacs.', 'sac', 5.29, 2000, 5, 1, 'media:granules'],
    ['granules-briquettes', 'Palette de granulés – 66 sacs (990 kg)', "La palette complète de granulés DINplus, livrée au pied de chez vous. Environ 0,37 € le kilo : le format le plus économique pour l'hiver.", 'palette', 369, 30, 1, 1, 'media:palette'],
    ['granules-briquettes', 'Bûches de bois compressé – pack 10 kg', 'Sciure de bois compressée sans additif : brûle 2 à 3 fois plus longtemps qu\'une bûche classique, idéal en appoint.', 'pack', 5.9, 400, 2, 0, 'media:briquettes'],
    ['bois-de-construction', 'Bastaing épicéa traité 63×175 mm – 4 m', 'Épicéa traité classe 2 pour planchers, solivages et structures intérieures.', 'pièce', 21.5, 150, 1, 1, 'media:bastaing'],
    ['bois-de-construction', 'Chevron épicéa traité 63×75 mm – 4 m', 'Chevron traité classe 2 pour charpentes légères, ossatures et toitures.', 'pièce', 7.7, 300, 1, 0, 'media:chevron'],
    ['planches-lambris', 'Planche pin rabotée 27×200 mm – 2,40 m', 'Pin raboté 4 faces, arêtes adoucies, prêt à poser ou à peindre.', 'pièce', 15.9, 200, 1, 0, 'media:planche'],
    ['planches-lambris', 'Lambris pin 12 mm – choix A', 'Lambris pin rainé-bouveté, choix A, peu de nœuds. Vendu au m².', 'm²', 14.9, null, 5, 0, 'media:lambris'],
    ['poutres-charpente', 'Poutre chêne massif 200×200 mm', 'Chêne brut de sciage pour charpente ou poutre apparente. Longueur sur demande, prix au mètre linéaire.', 'm', 55, null, 2, 1, 'media:poutre-chene'],
    ['poutres-charpente', 'Poutre douglas 75×225 mm', 'Douglas naturellement durable (classe 3 sans traitement), pour structures extérieures et pergolas. Prix au mètre linéaire.', 'm', 13.5, null, 2, 0, 'media:poutre-douglas'],
  ];
  const insProd = db.prepare(`INSERT INTO products (category_id, name, slug, description, unit, price, stock, min_qty, featured, image)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const { slugify } = require('./utils');
  for (const [cat, name, desc, unit, price, stock, minQty, featured, img] of products) {
    insProd.run(ids[cat], name, slugify(name), desc, unit, Math.round(price * factor), stock, minQty, featured, img);
  }
  console.log('Données de démonstration créées (catégories et produits).');
}
seed();

// ---------- Gammes ajoutées : poêles & foyers, chalets sur devis (une seule fois) ----------
function seedStovesAndChalets() {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'seed_poeles_chalets'").get()) return;
  const factor = 10 ** config.currencyDecimals;
  const { slugify } = require('./utils');
  db.tx(() => {
    const nextSort = db.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM categories').get().n;
    const insCat = db.prepare('INSERT OR IGNORE INTO categories (name, slug, description, sort, image) VALUES (?, ?, ?, ?, ?)');
    insCat.run('Poêles & foyers à bois', 'poeles-foyers', 'Poêles à bûches, inserts et foyers fermés à haut rendement. Pose possible sur devis.', nextSort, 'media:cheminee');
    insCat.run('Chalets en bois', 'chalets-bois', 'Chalets habitables, en kit ou abris de jardin, fabriqués sur mesure. Prix sur devis.', nextSort + 1, 'media:chalet-bois');
    const catId = (slug) => db.prepare('SELECT id FROM categories WHERE slug = ?').get(slug).id;

    // [catégorie, nom, description, unité, prix TTC, stock, min, phare, image, sur devis]
    const products = [
      ['poeles-foyers', 'Poêle à bois en fonte 8 kW', "Poêle à bûches en fonte, label Flamme Verte 7★, rendement > 78 %. Bûches jusqu'à 50 cm, vitre autonettoyante. Chauffe jusqu'à 100 m². Pose et raccordement sur devis.", 'pièce', 1290, 5, 1, 1, 'media:poele-fonte', 0],
      ['poeles-foyers', 'Poêle à bois acier 6 kW', 'Poêle compact en acier, Flamme Verte 7★, rendement 80 %. Idéal pour 40 à 80 m². Bûches de 33 cm. Pose et raccordement sur devis.', 'pièce', 890, 5, 1, 0, 'media:poele', 0],
      ['poeles-foyers', 'Insert de cheminée 9 kW', "Insert à encastrer dans une cheminée ouverte existante : multiplie le rendement par 5 (de 15 % à plus de 75 %). Bûches de 50 cm. Pose sur devis après visite.", 'pièce', 1590, 3, 1, 1, 'media:insert-feu', 0],
      ['poeles-foyers', 'Foyer fermé panoramique 12 kW', 'Foyer fermé à vision panoramique pour cheminée neuve ou en rénovation, rendement > 75 %. Habillage et pose sur devis.', 'pièce', 2490, 2, 1, 0, 'media:foyer', 0],
      ['chalets-bois', 'Chalet habitable en bois sur mesure', "Chalet à ossature bois ou en madriers massifs, conçu selon vos plans et votre terrain (surface, isolation, menuiseries). Étude, fabrication et montage : décrivez votre projet, nous vous envoyons un devis détaillé dans le chat.", 'projet', 0, null, 1, 1, 'media:chalet-neige', 1],
      ['chalets-bois', 'Chalet en kit madriers 44 mm', "Chalet en madriers d'épicéa 44 mm à assembler, de 10 à 40 m², livré avec plans de montage. Montage par notre équipe en option. Prix selon dimensions : sur devis.", 'projet', 0, null, 1, 0, 'media:chalet-rondins', 1],
      ['chalets-bois', 'Abri et chalet de jardin en bois', 'Abri de jardin, atelier ou bureau de jardin en bois traité, fabriqué aux dimensions de votre terrain. Dalle et montage possibles. Prix sur devis.', 'projet', 0, null, 1, 0, 'media:chalet-foret', 1],
    ];
    const insProd = db.prepare(`INSERT OR IGNORE INTO products (category_id, name, slug, description, unit, price, stock, min_qty, featured, image, on_quote)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const specs = require('./product-specs.json'); // fiches détaillées (caractéristiques techniques)
    for (const [cat, name, desc, unit, price, stock, minQty, featured, img, onQuote] of products) {
      insProd.run(catId(cat), name, slugify(name), specs[slugify(name)] || desc, unit, Math.round(price * factor), stock, minQty, featured, img, onQuote);
    }
    db.setSetting('seed_poeles_chalets', new Date().toISOString());
  });
  console.log('Gammes ajoutées : poêles & foyers, chalets en bois (sur devis).');
}
seedStovesAndChalets();

module.exports = db;
