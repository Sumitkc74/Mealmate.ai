import { io, type Socket } from 'socket.io-client';

/**
 * Shared realtime socket, pinned to one account at a time.
 *
 * The server authenticates the handshake from the httpOnly cookie, so a
 * socket opened under account A keeps A's rooms even after the cookie
 * switches to B. The manager therefore records which account the socket
 * was opened for: asking for a socket as a different account disconnects
 * the old one and opens a fresh handshake under the new cookie, and
 * disconnectRealtimeSocket() (called on any identity change) tears it
 * down immediately.
 */
let socket: Socket | null = null;
let socketUserId: string | null = null;

export function getRealtimeSocket(userId: string): Socket {
  if (socket && socketUserId !== userId) {
    socket.disconnect();
    socket = null;
    socketUserId = null;
  }
  if (!socket) {
    socketUserId = userId;
    socket = io({
      path: '/api/realtime',
      // Vercel rewrites cannot proxy WebSocket upgrades, so production
      // uses Socket.IO long-polling through the same-origin /api proxy
      // (auth cookie stays first-party). Dev keeps websocket first.
      transports: import.meta.env.PROD ? ['polling'] : ['websocket', 'polling'],
      withCredentials: true,
      reconnection: true,
    });
  } else if (!socket.connected) {
    // Same account, dropped connection: reconnecting re-runs the
    // handshake; hooks re-join their rooms on the 'connect' event.
    socket.connect();
  }
  return socket;
}

export function disconnectRealtimeSocket(): void {
  if (socket) socket.disconnect();
  socket = null;
  socketUserId = null;
}

/** Test seam: which account the live socket (if any) belongs to. */
export function realtimeSocketUserId(): string | null {
  return socket ? socketUserId : null;
}
