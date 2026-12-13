import { createServer, STATUS_CODES } from "node:http";

const BODY_LIMIT = 1024 * 1024;

export function createWebhookServer(acceptWebhook) {
  const server = createServer(async (request, response) => {
    const receivedAt = Date.now();
    function send(status) {
      response.writeHead(status).end(STATUS_CODES[status]);
    }
    if (requestPath(request.url) !== "/webhook") return send(404);
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return send(405);
    }
    let body;
    try {
      body = await readLimitedBody(request);
    } catch {
      console.error("Webhook request interrupted");
      return send(400);
    }
    if (body === null) {
      response.setHeader("Connection", "close");
      return send(413);
    }

    // Shutdown can start during the read. Drain snapshots submitted jobs,
    // so don't yield between this check and submission.
    if (!server.listening) return send(503);
    try {
      const signature = request.headers["x-line-signature"];
      send(acceptWebhook(body, signature, receivedAt));
    } catch {
      console.error("Webhook processing failed");
      if (!response.headersSent && !response.destroyed) send(500);
    }
  });
  return server;
}

function requestPath(target) {
  // Prefix the origin so a leading // stays part of the path.
  if (target.startsWith("/")) {
    return URL.parse(`http://localhost${target}`)?.pathname;
  }
  if (/^https?:\/\//i.test(target)) return URL.parse(target)?.pathname;
}

async function readLimitedBody(request) {
  if (Number(request.headers["content-length"]) > BODY_LIMIT) return null;
  const chunks = [];
  let size = 0;
  // Keep the socket open on early return so we can send 413.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > BODY_LIMIT) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
