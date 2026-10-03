import http from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { initWebSocketRelay } from "./services/websocket.relay.js";

const app = createApp();
const server = http.createServer(app);

// Initialize real-time encrypted WebSocket relay attached to HTTP server
initWebSocketRelay(server);

server.listen(env.PORT, () => {
  console.info(`Raksha-Setu backend with WebSocket relay listening on port ${env.PORT}`);
});
