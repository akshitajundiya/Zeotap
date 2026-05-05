// WebSocket fan-out: every connected client receives Redis pub/sub events.
// Used by the dashboard to update the live feed without polling.

import type { FastifyInstance } from "fastify";
import { redisSub, PUBSUB_INCIDENT } from "../db/redis.js";
import { logger } from "../logger.js";

export async function registerWebsocket(app: FastifyInstance): Promise<void> {
  const sockets = new Set<{ send: (data: string) => void; close: () => void }>();

  await redisSub.subscribe(PUBSUB_INCIDENT);
  redisSub.on("message", (_chan, raw) => {
    for (const ws of sockets) {
      try {
        ws.send(raw);
      } catch {
        // socket might be closing — drop it
        sockets.delete(ws);
      }
    }
  });

  app.get("/ws", { websocket: true }, (socket) => {
    sockets.add(socket);
    logger.debug({ count: sockets.size }, "ws client connected");
    socket.send(JSON.stringify({ type: "hello", at: new Date().toISOString() }));

    // simple keepalive ping every 25s to keep proxies happy
    const ka = setInterval(() => {
      try {
        socket.send(JSON.stringify({ type: "ping", at: Date.now() }));
      } catch {
        clearInterval(ka);
      }
    }, 25_000);

    socket.on("close", () => {
      clearInterval(ka);
      sockets.delete(socket);
      logger.debug({ count: sockets.size }, "ws client disconnected");
    });
  });
}
