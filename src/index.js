import { once } from "node:events";
import { createPi, PI_ESCALATION_MS } from "./pi.js";
import { dataDir, readConfig } from "./config.js";
import { handleMessage } from "./message-handler.js";
import { createQueue } from "./message-queue.js";
import { createWebhookServer } from "./server.js";
import { acceptWebhook } from "./webhook.js";

const SHUTDOWN_DEADLINE_SECONDS = 90;
// Allow one more second after SIGKILL for the OS to report child exit.
const CLEANUP_RESERVE_MS = PI_ESCALATION_MS + 1000;

export async function start() {
  const config = await readConfig();
  const pi = await createPi(dataDir, config.model);
  if (!pi) return;
  const { server, drain } = createBot(config, dataDir, pi);
  server.listen(config.port, config.ip);
  await once(server, "listening");
  console.log(`Listening on ${config.ip}:${config.port}`);

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log("Shutting down; draining accepted messages");
    server.close();
    const total = SHUTDOWN_DEADLINE_SECONDS * 1000;
    const force = setTimeout(pi.stop, total - CLEANUP_RESERVE_MS);
    const deadline = setTimeout(() => {
      console.error(
        `Shutdown deadline exceeded after ${SHUTDOWN_DEADLINE_SECONDS} seconds`
      );
      process.exit(1);
    }, total);
    // Draining jobs includes waiting for cancelled Pi children to exit.
    await drain();
    server.closeAllConnections();
    clearTimeout(force);
    clearTimeout(deadline);
    console.log("Shutdown complete");
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

export function createBot(config, directory, pi) {
  const runtime = { token: config.lineChannelAccessToken, directory, pi };
  const queue = createQueue(event => handleMessage(event, runtime));
  const server = createWebhookServer((body, signature, receivedAt) =>
    acceptWebhook(body, signature, config, queue, receivedAt));
  return { server, drain: queue.drain };
}
