import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const settings = {
  lineChannelSecret: "channel-secret",
  lineChannelAccessToken: "line-token",
  model: "example/model:low"
};

export async function temporaryDirectory(t) {
  const path = await mkdtemp(join(tmpdir(), "line-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

export function groupMessage(text, userId = "U1", groupId = "G1") {
  return {
    type: "message",
    replyToken: `reply-${text}`,
    message: {
      type: "text", id: `id-${text}`, text, quoteToken: `quote-${text}`
    },
    source: { type: "group", groupId, userId }
  };
}

export function botMention(text) {
  const event = groupMessage(text);
  event.message.mention = { mentionees: [{ type: "user", isSelf: true }] };
  return event;
}

export function sign(body, secret = settings.lineChannelSecret) {
  return createHmac("sha256", secret).update(body).digest("base64");
}

const localFetch = globalThis.fetch;
export function post(url, body, signature = sign(body)) {
  return localFetch(`${url}/webhook`, {
    method: "POST", headers: { "x-line-signature": signature }, body
  });
}

export function stubFetch(t, respond) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return respond(String(url), init);
  });
  return calls;
}

export function responseWithBrokenBody(status) {
  return new Response(new ReadableStream({
    start(controller) { controller.error(new Error("body failed")); }
  }), { status });
}

export function silenceConsoleError(t) {
  return t.mock.method(console, "error", () => {});
}
