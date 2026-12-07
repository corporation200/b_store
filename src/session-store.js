const session = require('express-session');

/** Stockage des sessions dans SQLite (survit aux redémarrages du serveur). */
class SqliteStore extends session.Store {
  constructor(db, ttlMs = 7 * 24 * 3600 * 1000) {
    super();
    this.db = db;
    this.ttl = ttlMs;
    this.stmtGet = db.prepare('SELECT sess, expires FROM sessions WHERE sid = ?');
    this.stmtSet = db.prepare(`INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires`);
    this.stmtDel = db.prepare('DELETE FROM sessions WHERE sid = ?');
    this.stmtTouch = db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?');
    const purge = db.prepare('DELETE FROM sessions WHERE expires < ?');
    setInterval(() => purge.run(Date.now()), 15 * 60 * 1000).unref();
  }

  expiry(sess) {
    return sess && sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + this.ttl;
  }

  get(sid, cb) {
    try {
      const row = this.stmtGet.get(sid);
      if (!row || row.expires < Date.now()) return cb(null, null);
      cb(null, JSON.parse(row.sess));
    } catch (err) { cb(err); }
  }

  set(sid, sess, cb) {
    try {
      this.stmtSet.run(sid, JSON.stringify(sess), this.expiry(sess));
      cb && cb(null);
    } catch (err) { cb && cb(err); }
  }

  destroy(sid, cb) {
    try { this.stmtDel.run(sid); cb && cb(null); } catch (err) { cb && cb(err); }
  }

  touch(sid, sess, cb) {
    try { this.stmtTouch.run(this.expiry(sess), sid); cb && cb(null); } catch (err) { cb && cb(err); }
  }
}

module.exports = SqliteStore;
