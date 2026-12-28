const { isObjectIdOrHexString } = require('mongoose');
const { userRoom } = require('./socketRooms');

const watchRoom = (userId) => `presence:${userId}`;

function registerPresence(io, socket) {
  const userId = socket.data.userId;
  const rooms = io.sockets.adapter.rooms;
  const online = (id) => Boolean(rooms.get(userRoom(id))?.size);
  const publish = (isOnline) => io.to(watchRoom(userId)).emit('presence:changed', { userId, online: isOnline });

  const alreadyOnline = online(userId);
  socket.join(userRoom(userId));
  if (!alreadyOnline) publish(true);

  socket.on('presence:watch', (id, reply) => {
    if (typeof reply !== 'function') return;
    if (typeof id !== 'string' || !isObjectIdOrHexString(id)) return reply(null);
    const target = id.toLowerCase();
    // Each socket displays one other user's presence at a time.
    if (socket.data.presenceTarget && socket.data.presenceTarget !== target) {
      socket.leave(watchRoom(socket.data.presenceTarget));
    }
    socket.data.presenceTarget = target;
    socket.join(watchRoom(target));
    reply(online(target));
  });

  socket.on('presence:unwatch', (id) => {
    if (!socket.data.presenceTarget || id !== socket.data.presenceTarget) return;
    socket.leave(watchRoom(id));
    delete socket.data.presenceTarget;
  });

  socket.on('disconnect', () => {
    if (!online(userId)) publish(false);
  });
}

module.exports = registerPresence;
