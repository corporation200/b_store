const db = require('./db');
const { isStaff } = require('./middleware');

let io = null;
function setIo(instance) { io = instance; }

const stmtOrderByRef = db.prepare('SELECT * FROM orders WHERE reference = ?');
const stmtInsert = db.prepare(`INSERT INTO messages (order_id, sender_id, kind, body, attachment, read_by_client, read_by_staff)
  VALUES (?, ?, ?, ?, ?, ?, ?)`);
const stmtGet = db.prepare(`
  SELECT m.*, u.name AS sender_name, u.role AS sender_role
  FROM messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.id = ?`);
const stmtList = db.prepare(`
  SELECT m.*, u.name AS sender_name, u.role AS sender_role
  FROM messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.order_id = ? ORDER BY m.id`);
const stmtEvent = db.prepare('INSERT INTO order_events (order_id, actor_id, action, detail) VALUES (?, ?, ?, ?)');
const stmtTouchOrder = db.prepare("UPDATE orders SET updated_at = datetime('now') WHERE id = ?");

function canAccessOrder(user, order) {
  if (!user || !order) return false;
  return isStaff(user) || order.user_id === user.id;
}

/** Format envoyé au navigateur (le texte est toujours affiché via textContent / échappement EJS). */
function serialize(m) {
  return {
    id: m.id,
    kind: m.kind,
    body: m.body,
    senderName: m.kind === 'system' ? 'Système' : m.sender_name,
    senderRole: m.kind === 'system' ? 'system' : m.sender_role,
    senderId: m.sender_id,
    attachment: m.attachment ? `/fichiers/chat/${m.attachment}` : null,
    createdAt: m.created_at,
  };
}

/** Enregistre un message et le diffuse en temps réel. sender = null pour un message système. */
function postMessage(order, sender, body, attachment = null) {
  const kind = sender ? 'user' : 'system';
  const fromStaff = !sender || isStaff(sender);
  const info = stmtInsert.run(
    order.id, sender ? sender.id : null, kind, body || '', attachment,
    fromStaff ? 0 : 1, // lu par le client s'il l'a écrit lui-même
    fromStaff ? 1 : 0, // lu par le personnel s'il vient du personnel / système
  );
  stmtTouchOrder.run(order.id);
  if (order.status === 'nouvelle' && sender && isStaff(sender)) {
    db.prepare("UPDATE orders SET status = 'en_discussion' WHERE id = ? AND status = 'nouvelle'").run(order.id);
    stmtEvent.run(order.id, sender.id, 'statut', 'nouvelle → en_discussion (première réponse du personnel)');
    if (io) io.to(`order:${order.id}`).emit('order:update', { status: 'en_discussion' });
  }
  const msg = serialize(stmtGet.get(info.lastInsertRowid));
  if (io) {
    io.to(`order:${order.id}`).emit('message', msg);
    if (!fromStaff) {
      io.to('staff').emit('notify', { reference: order.reference, from: sender.name, preview: (body || '📎 pièce jointe').slice(0, 80) });
    }
  }
  return msg;
}

function logEvent(orderId, actorId, action, detail) {
  stmtEvent.run(orderId, actorId, action, detail);
}

function notifyOrderUpdate(order, data) {
  if (io) io.to(`order:${order.id}`).emit('order:update', data);
}

function notifyStaff(event, data) {
  if (io) io.to('staff').emit(event, data);
}

module.exports = {
  setIo,
  canAccessOrder,
  postMessage,
  logEvent,
  notifyOrderUpdate,
  notifyStaff,
  serialize,
  listMessages: (orderId) => stmtList.all(orderId).map(serialize),
  getOrderByRef: (ref) => (typeof ref === 'string' ? stmtOrderByRef.get(ref) : undefined),
};
