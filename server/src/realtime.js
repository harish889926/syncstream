// Lets plain REST routes (which don't otherwise have access to the Socket.IO
// instance) push live updates to everyone connected to a room — e.g. telling
// every browser in the room "the playlist changed" right after an upload/scan/
// delete, so nobody's local video list goes stale relative to what's actually
// on the server.
let io = null;

export function setIO(instance) {
  io = instance;
}

export function emitToRoom(roomId, event, payload) {
  io?.to(roomId).emit(event, payload);
}
