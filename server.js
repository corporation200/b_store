const http = require('http');
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const compression = require('compression');

const config = require('./src/config');
const db = require('./src/db');
const SqliteStore = require('./src/session-store');
const { locals, csrfUnlessMultipart } = require('./src/middleware');
const setupSocket = require('./src/socket');
const { ensureAdmin } = require('./scripts/create-admin');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', config.trustProxy);
app.disable('x-powered-by');

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", 'https://fonts.googleapis.com'],
      styleSrcAttr: ["'unsafe-inline'"],
      mediaSrc: ["'self'"],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: config.cookieSecure ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  strictTransportSecurity: config.cookieSecure,
}));
app.use((req, res, next) => {
  // Le site n'utilise ni caméra, ni micro, ni géolocalisation, ni paiement intégré au navigateur.
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  next();
});
app.use(compression());

app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: config.isProd ? '7d' : 0 }));
app.use('/images/produits', express.static(config.productUploads, { maxAge: '30d', fallthrough: true }));

const sessionMiddleware = session({
  name: 'bois.sid',
  secret: config.sessionSecret,
  store: new SqliteStore(db),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: 7 * 24 * 3600 * 1000,
  },
});
app.use(sessionMiddleware);
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
app.use(locals);
app.use(csrfUnlessMultipart);

app.use(require('./src/routes/public'));
app.use(require('./src/routes/auth'));
app.use(require('./src/routes/shop'));
app.use('/admin', require('./src/routes/admin'));

app.get('/sante', (req, res) => res.json({ ok: true }));

app.use((req, res) => {
  res.status(404).render('error', { title: 'Page introuvable', status: 404, message: 'Cette page n\'existe pas ou a été déplacée.' });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  const message = status >= 500 ? 'Une erreur interne est survenue. Réessayez dans un instant.' : err.message;
  if (req.xhr || (req.get('accept') || '').includes('application/json')) return res.status(status).json({ error: message });
  if (!res.locals.u) {
    res.locals.u = require('./src/utils');
    res.locals.siteName = config.siteName;
    res.locals.settings = db.getSettings();
    res.locals.csrfToken = '';
    res.locals.cartCount = 0;
    res.locals.unread = 0;
    res.locals.flash = [];
    res.locals.currentPath = req.path;
    res.locals.user = null;
    res.locals.isStaff = false;
    res.locals.currency = config.currency;
  }
  res.status(status).render('error', { title: 'Erreur', status, message });
});

const server = http.createServer(app);
setupSocket(server, sessionMiddleware);

ensureAdmin().then(() => {
  server.listen(config.port, config.host, () => {
    console.log(`${config.siteName} en ligne sur http://${config.host}:${config.port}`);
  });
});

function shutdown() {
  console.log('Arrêt en cours…');
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
