require('dotenv').config({ quiet: true });
const path = require('path');

const env = process.env;
const isProd = env.NODE_ENV === 'production';

const config = {
  isProd,
  port: parseInt(env.PORT, 10) || 3000,
  host: env.HOST || '127.0.0.1',
  siteName: env.SITE_NAME || 'Landes Forêt Bois',
  siteUrl: env.SITE_URL || '',
  sessionSecret: env.SESSION_SECRET || 'dev-secret-a-changer',
  cookieSecure: env.COOKIE_SECURE === 'true',
  trustProxy: env.TRUST_PROXY === undefined ? (isProd ? 1 : false) : (/^\d+$/.test(env.TRUST_PROXY) ? parseInt(env.TRUST_PROXY, 10) : env.TRUST_PROXY === 'true'),
  dataDir: path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data')),
  currency: env.CURRENCY || '€',
  currencyDecimals: env.CURRENCY_DECIMALS !== undefined ? parseInt(env.CURRENCY_DECIMALS, 10) : 2,
  timezone: env.TZ_DISPLAY || 'Europe/Paris',
  maxPendingOrders: parseInt(env.MAX_PENDING_ORDERS, 10) || 3,
  admin: {
    email: env.ADMIN_EMAIL || '',
    password: env.ADMIN_PASSWORD || '',
    name: env.ADMIN_NAME || 'Administrateur',
  },
};

config.uploadsDir = path.join(config.dataDir, 'uploads');
config.productUploads = path.join(config.uploadsDir, 'products');
config.chatUploads = path.join(config.uploadsDir, 'chat');

if (isProd && (config.sessionSecret === 'dev-secret-a-changer' || config.sessionSecret.length < 32)) {
  console.error('ERREUR : définissez SESSION_SECRET (au moins 32 caractères) dans le fichier .env');
  process.exit(1);
}

module.exports = config;
