const express = require('express');
const db = require('../db');

const router = express.Router();

const stmtCategories = db.prepare('SELECT * FROM categories ORDER BY sort, name');

function reviewStats() {
  return db.prepare('SELECT COUNT(*) AS n, ROUND(AVG(rating), 1) AS avg FROM reviews WHERE visible = 1').get();
}

function latestReviews(limit) {
  return db.prepare(`SELECT r.rating, r.comment, r.city, r.created_at, u.name FROM reviews r JOIN users u ON u.id = r.user_id
    WHERE r.visible = 1 ORDER BY r.id DESC LIMIT ?`).all(limit);
}

/** Prénom + initiale du nom (protège la vie privée des clients). */
function shortName(name) {
  const parts = String(name).trim().split(/\s+/);
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0];
}

router.get('/', (req, res) => {
  const featured = db.prepare(`
    SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.active = 1 AND p.featured = 1 ORDER BY c.sort, p.id LIMIT 8`).all();
  const priceBoard = db.prepare(`
    SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE p.active = 1 ORDER BY c.sort, p.price`).all();
  // Prix d'appel affichés dans le héros (le moins cher de chaque type actif).
  const logs = db.prepare(`SELECT p.id, p.name, p.price, p.unit, p.min_qty FROM products p JOIN categories c ON c.id = p.category_id
    WHERE p.active = 1 AND c.slug = 'bois-de-chauffage' AND p.unit = 'stère' ORDER BY p.price LIMIT 1`).get();
  const pellets = db.prepare(`SELECT p.id, p.name, p.price, p.unit, p.min_qty FROM products p
    WHERE p.active = 1 AND p.unit = 'sac' AND p.name LIKE '%granul%' ORDER BY p.price LIMIT 1`).get();
  const lastUpdate = db.prepare("SELECT MAX(created_at) AS d FROM products").get().d;
  res.render('index', {
    title: 'Bois de chauffage, granulés et bois d\'œuvre livrés chez vous',
    featured, priceBoard, logs, pellets, lastUpdate,
    categories: stmtCategories.all(),
    stats: reviewStats(),
    reviews: latestReviews(6).map((r) => ({ ...r, name: shortName(r.name) })),
    isHome: true,
  });
});

router.get('/avis', (req, res) => {
  res.render('reviews', {
    title: 'Avis clients vérifiés',
    stats: reviewStats(),
    reviews: latestReviews(200).map((r) => ({ ...r, name: shortName(r.name) })),
  });
});

// Date d'entrée en vigueur des CGV et de la politique de confidentialité (à changer à chaque modification).
const LEGAL_DATE = '13 décembre 2026';
router.get('/cgv', (req, res) => {
  res.render('cgv', { title: 'Conditions générales de vente', cgvDate: LEGAL_DATE });
});
router.get('/confidentialite', (req, res) => {
  res.render('privacy', { title: 'Politique de confidentialité', cgvDate: LEGAL_DATE });
});

router.get('/mentions-legales', (req, res) => {
  res.render('legal', { title: 'Mentions légales' });
});

router.get('/catalogue', (req, res) => {
  const categories = stmtCategories.all();
  const slug = typeof req.query.categorie === 'string' ? req.query.categorie : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  const current = categories.find((c) => c.slug === slug) || null;

  let sql = `SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.active = 1`;
  const params = [];
  if (current) { sql += ' AND p.category_id = ?'; params.push(current.id); }
  if (q) { sql += ' AND (p.name LIKE ? OR p.description LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
  sql += ' ORDER BY c.sort, p.name';

  res.render('catalogue', { title: current ? current.name : 'Catalogue', products: db.prepare(sql).all(...params), categories, current, q });
});

router.get('/produit/:slug', (req, res, next) => {
  const product = db.prepare(`
    SELECT p.*, c.name AS category_name, c.slug AS category_slug FROM products p
    LEFT JOIN categories c ON c.id = p.category_id WHERE p.slug = ? AND p.active = 1`).get(req.params.slug);
  if (!product) return next();
  const related = db.prepare(`SELECT * FROM products WHERE active = 1 AND category_id = ? AND id != ? LIMIT 4`)
    .all(product.category_id, product.id);
  res.render('product', { title: product.name, product, related });
});

router.get('/securite', (req, res) => {
  res.render('security', { title: 'Sécurité & anti-arnaque' });
});

router.get('/comment-ca-marche', (req, res) => {
  res.render('how', { title: 'Comment commander' });
});

module.exports = router;
