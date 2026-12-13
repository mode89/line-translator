import { once } from "node:events";
import { join } from "node:path";
import { dataDir, readConfig } from "./config.js";
import { handleMessage } from "./message-handler.js";
import { createQueue } from "./message-queue.js";
import { createWebhookServer } from "./server.js";
import { acceptWebhook } from "./webhook.js";

const SHUTDOWN_DEADLINE_SECONDS = 60;

export async function start() {
  const config = await readConfig();
  const { server, drain } = createBot(config, dataDir);
  server.listen(config.port, config.ip);
  await once(server, "listening");
  console.log(`Listening on ${config.ip}:${config.port}`);

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log("Shutting down; draining accepted messages");
    server.close();
    const deadline = setTimeout(() => {
      console.error(
        `Shutdown deadline exceeded after ${SHUTDOWN_DEADLINE_SECONDS} seconds`
      );
      process.exit(1);
    }, SHUTDOWN_DEADLINE_SECONDS * 1000);
    await drain();
    server.closeAllConnections();
    clearTimeout(deadline);
    console.log("Shutdown complete");
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

export function createBot(config, directory) {
  const historyDir = join(directory, "history");
  const queue = createQueue(event => handleMessage(event, config, historyDir));
  const server = createWebhookServer((body, signature) =>
    acceptWebhook(body, signature, config, queue));
  return { server, drain: queue.drain };
}
