const userRoom = (userId) => `user:${userId}`;

const emitToUsers = (io, userIds, event, payload) => {
  io?.to(userIds.map(userRoom)).emit(event, payload);
};

module.exports = { userRoom, emitToUsers };
