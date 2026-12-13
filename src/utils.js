const crypto = require('crypto');
const config = require('./config');

const ORDER_STATUSES = {
  nouvelle: 'Nouvelle, en attente du personnel',
  en_discussion: 'En discussion',
  confirmee: 'Confirmée',
  en_livraison: 'En livraison',
  livree: 'Livrée / retirée',
  annulee: 'Annulée',
};
const PAYMENT_STATUSES = {
  non_paye: 'Non payé',
  paye: 'Payé (vérifié)',
  rembourse: 'Remboursé',
};
const CLOSED_STATUSES = ['livree', 'annulee'];

function formatPrice(minor) {
  const value = (Number(minor) || 0) / 10 ** config.currencyDecimals;
  const num = new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: config.currencyDecimals,
    maximumFractionDigits: config.currencyDecimals,
  }).format(value);
  return `${num} ${config.currency}`;
}

/** "12,50" ou "12.5" -> unités mineures (entier). Retourne null si invalide. */
function parsePrice(input) {
  if (input === undefined || input === null) return null;
  const s = String(input).replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const value = Math.round(parseFloat(s) * 10 ** config.currencyDecimals);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function priceInput(minor) {
  return ((Number(minor) || 0) / 10 ** config.currencyDecimals).toFixed(config.currencyDecimals);
}

function slugify(str) {
  return String(str)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'produit';
}

function generateReference() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let rand = '';
  for (const b of bytes) rand += alphabet[b % alphabet.length];
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `LFB-${ymd}-${rand}`;
}

/** Les dates SQLite sont en UTC sans "Z". */
function toDate(sqlDate) {
  if (!sqlDate) return null;
  return new Date(sqlDate.replace(' ', 'T') + 'Z');
}

function formatDate(sqlDate, withTime = true) {
  const d = toDate(sqlDate);
  if (!d) return '';
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: config.timezone,
    dateStyle: 'short',
    ...(withTime ? { timeStyle: 'short' } : {}),
  }).format(d);
}

function isEmail(s) {
  return typeof s === 'string' && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

function isPhone(s) {
  return typeof s === 'string' && /^\+?[0-9 ().-]{8,20}$/.test(s.trim());
}

function str(v, max = 500) {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, max);
}

/** URL d'image d'un produit / d'une catégorie. "media:nom" = photo fournie avec le site. */
function imageUrl(image, size = 'lg') {
  if (!image) return '/static/img/bois.svg';
  if (image.startsWith('media:')) {
    const name = image.slice(6).replace(/[^a-z0-9-]/g, '');
    return `/static/media/photos/${name}${size === 'sm' ? '-sm' : ''}.jpg`;
  }
  return '/images/produits/' + image;
}

/**
 * Découpe une description produit en blocs pour un affichage soigné :
 * « Titre : » → intertitre, « • Clé : valeur » → tableau de caractéristiques, « • texte » → liste.
 */
function richDescription(text) {
  const blocks = [];
  const last = () => blocks[blocks.length - 1];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) { blocks.push({ type: 'break' }); continue; }
    const bullet = line.match(/^[•\-]\s*(.+)$/);
    if (bullet) {
      const kv = bullet[1].match(/^([^:]{2,40}?)\s*:\s*(.+)$/);
      if (kv && last()?.type !== 'list') {
        if (last()?.type !== 'specs') blocks.push({ type: 'specs', rows: [] });
        last().rows.push([kv[1], kv[2]]);
      } else if (last()?.type === 'specs') {
        last().rows.push([bullet[1], null]); // ligne sans valeur au milieu d'un tableau
      } else {
        if (last()?.type !== 'list') blocks.push({ type: 'list', items: [] });
        last().items.push(bullet[1]);
      }
    } else if (/^[^.!?]{2,60}\s:$/.test(line)) {
      blocks.push({ type: 'h', text: line.replace(/\s*:$/, '') });
    } else if (last()?.type === 'p') {
      last().text += ' ' + line;
    } else {
      blocks.push({ type: 'p', text: line });
    }
  }
  return blocks.filter((b) => b.type !== 'break');
}

const COUNTABLE_UNITS = new Set(['pièce', 'stère', 'sac', 'palette', 'pack', 'projet', 'planche', 'poutre']);
/** « 5 pièce » → « 5 pièces » (les unités de mesure comme m ou m² restent invariables). */
function unitLabel(unit, n) {
  return n > 1 && COUNTABLE_UNITS.has(unit) ? unit + 's' : unit;
}

function isBundledImage(image) {
  return typeof image === 'string' && image.startsWith('media:');
}

module.exports = {
  richDescription,
  unitLabel,
  imageUrl,
  isBundledImage,
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  CLOSED_STATUSES,
  formatPrice,
  parsePrice,
  priceInput,
  slugify,
  generateReference,
  toDate,
  formatDate,
  isEmail,
  isPhone,
  str,
};
