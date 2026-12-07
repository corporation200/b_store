const { Server } = require('socket.io');
const db = require('./db');
const chat = require('./chat');
const { isStaff } = require('./middleware');
const { CLOSED_STATUSES } = require('./utils');

const stmtUser = db.prepare('SELECT id, name, role, blocked FROM users WHERE id = ?');

module.exports = function setupSocket(httpServer, sessionMiddleware) {
  const io = new Server(httpServer, {
    maxHttpBufferSize: 64 * 1024,
    cors: { origin: false },
  });
  io.engine.use(sessionMiddleware);
  chat.setIo(io);

  io.on('connection', (socket) => {
    const sess = socket.request.session;
    const userId = sess && sess.userId;
    const user = userId ? stmtUser.get(userId) : null;
    if (!user || user.blocked) return socket.disconnect(true);
    if (isStaff(user)) socket.join('staff');

    // Limitation simple : 10 messages / 10 secondes par connexion.
    let bucket = [];
    const allow = () => {
      const now = Date.now();
      bucket = bucket.filter((t) => now - t < 10000);
      if (bucket.length >= 10) return false;
      bucket.push(now);
      return true;
    };

    const access = (ref) => {
      const order = chat.getOrderByRef(ref);
      // Recharge l'utilisateur : un blocage ou changement de rôle s'applique immédiatement.
      const fresh = stmtUser.get(user.id);
      if (!fresh || fresh.blocked) { socket.disconnect(true); return null; }
      return chat.canAccessOrder(fresh, order) ? { order, fresh } : null;
    };

    socket.on('join', (data, cb) => {
      const a = access(data && data.ref);
      if (!a) return typeof cb === 'function' && cb({ error: 'Accès refusé.' });
      socket.join(`order:${a.order.id}`);
      typeof cb === 'function' && cb({ ok: true });
    });

    socket.on('message', (data, cb) => {
      const reply = typeof cb === 'function' ? cb : () => {};
      const a = access(data && data.ref);
      if (!a) return reply({ error: 'Accès refusé.' });
      if (!socket.rooms.has(`order:${a.order.id}`)) return reply({ error: 'Rejoignez d\'abord la discussion.' });
      if (CLOSED_STATUSES.includes(a.order.status)) return reply({ error: 'Cette discussion est clôturée.' });
      const body = typeof data.body === 'string' ? data.body.trim() : '';
      if (!body) return reply({ error: 'Message vide.' });
      if (body.length > 2000) return reply({ error: 'Message trop long (2000 caractères max).' });
      if (!allow()) return reply({ error: 'Vous envoyez des messages trop vite.' });
      const msg = chat.postMessage(a.order, a.fresh, body);
      reply({ ok: true, id: msg.id });
    });

    socket.on('read', (data) => {
      const a = access(data && data.ref);
      if (!a) return;
      const col = isStaff(a.fresh) ? 'read_by_staff' : 'read_by_client';
      db.prepare(`UPDATE messages SET ${col} = 1 WHERE order_id = ?`).run(a.order.id);
    });

    socket.on('typing', (data) => {
      const a = access(data && data.ref);
      if (!a || !socket.rooms.has(`order:${a.order.id}`)) return;
      socket.to(`order:${a.order.id}`).emit('typing', { name: a.fresh.name, staff: isStaff(a.fresh) });
    });
  });

  return io;
};
