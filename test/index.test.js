import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import { validateConfig } from "../src/config.js";
import { createBot } from "../src/index.js";
import { createWebhookServer } from "../src/server.js";
import { readMetadata } from "../src/storage.js";
import {
  botMention, groupMessage, post, responseWithBrokenBody, settings, sign,
  silenceConsoleError, stubFetch, temporaryDirectory
} from "./support/fakes.js";

const localFetch = globalThis.fetch;

describe("LINE webhook", { timeout: 10000 }, () => {
  it("routes requests and checks the signature before parsing", async t => {
    const { url } = await listen(t);
    assert.equal((await localFetch(`${url}/other`)).status, 404);
    const method = await localFetch(`${url}/webhook`);
    assert.equal(method.status, 405);
    assert.equal(method.headers.get("allow"), "POST");
    assert.equal((await post(url, "bad JSON", "bad")).status, 401);
    assert.equal((await post(url, "bad JSON")).status, 400);
    assert.equal((await post(url, "")).status, 400);
    assert.equal((await post(url, ' { "events": [] } ')).status, 200);
  });

  it("reports unexpected webhook errors privately as 500", async t => {
    const errors = silenceConsoleError(t);
    const server = createWebhookServer(() => {
      throw new Error("private details");
    });
    const url = await listenOnLoopback(t, server);
    const response = await post(url, '{"events":[]}');
    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /private/);
    assert.deepEqual(errors.mock.calls.map(call => call.arguments),
      [["Webhook processing failed"]]);
  });

  it("routes signed origin-form and absolute-form requests", async t => {
    const { url } = await listen(t);
    const body = '{"events":[]}';
    const signature = sign(body);
    async function status(path) {
      const req = request(url, {
        path, method: "POST", headers: { "x-line-signature": signature }
      });
      req.end(body);
      const [response] = await once(req, "response");
      response.resume();
      return response.statusCode;
    }
    assert.equal(await status("http://example.test/webhook"), 200);
    assert.equal(await status("https://example.test/webhook?q=1"), 200);
    assert.equal(await status("http://example.test:99999/webhook"), 404);
    assert.equal(await status("/webhook?q=1"), 200);
    for (const origin of ["", "http://example.test"]) {
      assert.equal(await status(`${origin}/./webhook`), 200);
      assert.equal(await status(`${origin}/test/../webhook?q=1`), 200);
      assert.equal(await status(`${origin}/other?/webhook`), 404);
      assert.equal(await status(`${origin}//example.test/webhook`), 404);
      assert.equal(await status(`${origin}/webhook/../other`), 404);
    }
  });

  it("limits both declared and streamed bodies to 1 MiB", async t => {
    const { url } = await listen(t);
    const body = '{"events":[]}'.padEnd(1024 * 1024);
    assert.equal((await post(url, body)).status, 200);
    assert.equal((await post(url, body + " ")).status, 413);
    const response = await localFetch(`${url}/webhook`, {
      method: "POST", duplex: "half", body: Readable.from([body, " "])
    });
    assert.equal(response.status, 413);
  });

  it("accepts only eligible messages from the configured group", async t => {
    const info = t.mock.method(console, "log", () => {});
    const bot = await listen(t, { allowedGroupId: "G1" });
    const event = groupMessage("hi");
    await bot.send(
      null, { ...event, type: "follow" }, { ...event, replyToken: null },
      { ...event, message: { type: "sticker" } },
      { ...event, source: { type: "user", userId: "U1" } },
      { ...event, source: { type: "room", roomId: "R1" } },
      groupMessage("other", "U1", "G2")
    );
    assert.deepEqual(bot.calls, []);
    assert.equal(info.mock.callCount(), 0);
    await bot.send(event);
    assert.equal(bot.replies.length, 1);
  });

  it("traces redelivery and includes queue time for duplicates", async t => {
    const info = t.mock.method(console, "log", () => {});
    let now = 10000;
    t.mock.method(Date, "now", () => now);
    const bot = await listen(t, {
      answer() {
        now += 300;
        return "private translation";
      }
    });
    const event = groupMessage("private message");
    event.message.id = "123";
    event.timestamp = 1800;
    const retry = { ...event, deliveryContext: { isRedelivery: true } };
    await bot.send(event, retry);
    assert.deepEqual(info.mock.calls.map(c => c.arguments.join(" ")), [
      "Message received: id=123",
      "Message redelivered: id=123 delay=8200ms",
      "Answer received: id=123 elapsed=300ms",
      "Reply accepted: id=123 elapsed=300ms",
      "Duplicate ignored: id=123 elapsed=300ms"
    ]);
  });

  it("logs silence and only successful fallback deliveries", async t => {
    const info = t.mock.method(console, "log", () => {});
    const errors = silenceConsoleError(t);
    t.mock.method(Date, "now", () => 100);
    let status = 400;
    const bot = await listen(t, {
      answer: () => "NO_RESPONSE",
      lineReply: () => new Response("private", { status })
    });
    const event = botMention("@Bot private");
    event.message.id = "456";
    await bot.send(event);
    status = 200;
    await bot.send(event);
    assert.deepEqual(errors.mock.calls.map(c => c.arguments.join(" ")), [
      "LINE reply failed: id=456 elapsed=0ms status=400"
    ]);
    assert.deepEqual(info.mock.calls.map(c => c.arguments.join(" ")), [
      "Message received: id=456",
      "Silence requested: id=456 elapsed=0ms",
      "Message received: id=456",
      "Silence requested: id=456 elapsed=0ms",
      "Fallback delivered: id=456 elapsed=0ms"
    ]);
  });

  it("quotes and truncates translations but stores only IDs", async t => {
    const answer = "x".repeat(4999) + "😀";
    const bot = await listen(t, { answer: () => answer });
    await bot.send(groupMessage("こんにちは"));
    const text = answer.slice(0, 4999);
    assert.deepEqual(bot.replies, [{
      replyToken: "reply-こんにちは",
      messages: [{ type: "text", text, quoteToken: "quote-こんにちは" }]
    }]);
    assert.deepEqual(await bot.ids(), ["id-こんにちは"]);
  });

  it("handles missing user IDs and quote tokens", async t => {
    const bot = await listen(t);
    const event = botMention("@Bot");
    delete event.source.userId;
    delete event.message.quoteToken;
    await bot.send(event);
    assert.equal(bot.calls.some(call => call.url.includes("/member/")), false);
    assert.deepEqual(bot.prompts,
      ['---\nsender: "Unknown"\nto: you\n---\n@Bot']);
    assert.deepEqual(bot.replies[0].messages, [{ type: "text", text: "T" }]);
  });

  it("retains accepted replies even if LINE's body fails", async t => {
    const bot = await listen(t, {
      lineReply: () => responseWithBrokenBody(200)
    });
    const event = groupMessage("hi");
    await bot.send(event, event);
    assert.equal(bot.replies.length, 1);
    assert.deepEqual(await bot.ids(), ["id-hi"]);
  });

  it("answers multiple self mentions once and ignores redelivery", async t => {
    const bot = await listen(t);
    const text = "． 何？ @Bot\n@Bot  \n";
    const request = botMention(text);
    request.message.mention.mentionees.push({ type: "user", isSelf: true });
    await bot.send(request, request);
    assert.deepEqual(bot.prompts,
      [`---\nsender: "Alice"\nto: you\n---\n${text}`]);
    assert.deepEqual(bot.replies, [{
      replyToken: `reply-${text}`,
      messages: [{ type: "text", text: "T", quoteToken: `quote-${text}` }]
    }]);
    assert.deepEqual(await bot.ids(), [`id-${text}`]);

    const typed = groupMessage(text);
    typed.message.id = "typed";
    await bot.send(typed);
    assert.equal(bot.prompts[1], `---\nsender: "Alice"\n---\n${text}`);
    assert.deepEqual(await bot.ids(), [`id-${text}`, "typed"]);
  });

  it("passes punctuation-prefixed chat to Pi unchanged", async t => {
    const bot = await listen(t);
    const texts = [".help", "．質問", "。问题"];
    await bot.send(...texts.map(text => groupMessage(text)));
    assert.deepEqual(bot.prompts,
      texts.map(text => `---\nsender: "Alice"\n---\n${text}`));
  });

  it("deduplicates deliberate silence without a reply", async t => {
    const bot = await listen(t, { answer: () => "NO_RESPONSE" });
    await bot.send(groupMessage("one"), groupMessage("one"));
    assert.deepEqual(bot.replies, []);
    assert.deepEqual(await bot.ids(), ["id-one"]);
    assert.equal(bot.prompts.length, 1);
  });

  it("does not record failures or fallback deliveries", async t => {
    const errors = silenceConsoleError(t);
    let modelResponse, lineStatus;
    const bot = await listen(t, {
      answer: () => modelResponse,
      lineReply: () => new Response("private", { status: lineStatus })
    });
    async function send(event, response, replyStatus = 200) {
      modelResponse = response;
      lineStatus = replyStatus;
      await bot.send(event);
    }
    await send(groupMessage("first"), "one");
    await send(groupMessage("second"), "two");
    await send(groupMessage("private"), null);
    await send(botMention("@Bot private"), null);
    await send(botMention("@Bot decline"), "NO_RESPONSE");
    await send(groupMessage("bad"), "rejected", 400);
    const request = botMention("@Bot retry");
    await send(request, "undelivered", 400);
    assert.deepEqual(await bot.ids(), ["id-first", "id-second"]);
    const fallback = "⚠️ Sorry, I couldn't answer that right now.";
    assert.deepEqual(bot.replies.map(reply => reply.messages[0].text),
      ["one", "two", fallback, fallback, "rejected", "undelivered"]);
    await send(request, "ok");
    assert.equal(bot.replies.at(-1).messages[0].text, "ok");
    assert.deepEqual(await bot.ids(),
      ["id-first", "id-second", request.message.id]);
    const logs = errors.mock.calls.flatMap(call => call.arguments).join(" ");
    assert.doesNotMatch(logs, /private|undelivered|line-token/);
  });

  it("charges queue time and skips expired work before lookup", async t => {
    const log = silenceConsoleError(t);
    let now = 1000;
    t.mock.method(Date, "now", () => now);
    const deadlines = [];
    const bot = await listen(t, {
      answer(input, deadline) {
        deadlines.push(deadline);
        now += 30000;
        return deadlines.length === 1 ? "T" : null;
      }
    });
    const expired = botMention("@Bot expired");
    expired.message.id = "789";
    await bot.send(groupMessage("first"), groupMessage("second"), expired);
    assert.deepEqual(deadlines, [56000, 56000]);
    assert.equal(bot.calls.filter(c => c.url.includes("/member/")).length, 2);
    assert.equal(bot.replies.length, 1);
    assert.match(log.mock.calls[0].arguments[0],
      /Message expired: id=789 elapsed=60000ms/);
  });

  it("acknowledges immediately and serializes only the same group", async t => {
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    function answer(input) {
      if (input.endsWith("\nfirst")) {
        started.resolve();
        return pending.promise;
      }
      return "T";
    }
    const otherReply = Promise.withResolvers();
    const bot = await listen(t, {
      answer,
      lineReply({ replyToken }) {
        if (replyToken === "reply-other") otherReply.resolve();
        return new Response();
      }
    });
    const first = groupMessage("first");
    const accepted = bot.submit(first);
    await started.promise;
    await accepted;
    await bot.submit(first, groupMessage("second", "U2"));
    await bot.submit(groupMessage("other", "U2", "G2"));
    await otherReply.promise;
    assert.equal(bot.prompts.length, 2);
    assert.equal(bot.replies[0].replyToken, "reply-other");
    pending.resolve("Hello");
    await bot.drain();
    assert.equal(bot.prompts.length, 3);
    assert.equal(bot.prompts[2], '---\nsender: "Bob"\n---\nsecond');
    assert.deepEqual(await bot.ids(), ["id-first", "id-second"]);
    assert.deepEqual(await bot.ids("G2"), ["id-other"]);
    assert.equal(bot.calls.filter(c => c.url.includes("/member/")).length, 3);
  });

  it("orders by acceptance but starts the clock on receipt", async t => {
    let now = 1000;
    t.mock.method(Date, "now", () => now);
    const deadlines = [];
    const bot = await listen(t, {
      answer(input, deadline) {
        deadlines.push(deadline);
        return "T";
      }
    });
    const body = JSON.stringify({ events: [groupMessage("slow")] });
    const signature = sign(body);
    const slow = request(`${bot.url}/webhook`, {
      method: "POST", headers: { "x-line-signature": signature }
    });
    const received = once(bot.server, "request");
    slow.write(body.slice(0, 1));
    await received;
    now += 10000;
    await bot.send(groupMessage("fast"));
    slow.end(body.slice(1));
    const [response] = await once(slow, "response");
    response.resume();
    await bot.drain();
    assert.deepEqual(await bot.ids(), ["id-fast", "id-slow"]);
    assert.deepEqual(deadlines, [66000, 56000]);
  });

  it("skips corrupt metadata until repair while other groups run", async t => {
    const errors = silenceConsoleError(t);
    const bot = await listen(t);
    await bot.send(groupMessage("first"));
    await writeFile(bot.path, "private{");
    const count = bot.calls.length;
    await bot.send(groupMessage("blocked"));
    assert.equal(bot.calls.length, count);
    assert.equal(await readFile(bot.path, "utf8"), "private{");
    const log = errors.mock.calls[0].arguments.join(" ");
    assert.match(log, /id=id-blocked elapsed=\d+ms .*meta.jsonl.*line 1/);
    assert.doesNotMatch(log, /private|G1/);
    await bot.send(groupMessage("other", "U2", "G2"));
    assert.deepEqual(await bot.ids("G2"), ["id-other"]);
    const edit = { messageId: "edited" };
    await writeFile(bot.path, JSON.stringify(edit));
    await bot.send(groupMessage("blocked"));
    assert.deepEqual(await bot.ids(), ["edited", "id-blocked"]);
  });
});

async function listenOnLoopback(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function listen(t, {
  answer = () => "T",
  lineReply = () => new Response(),
  ...options
} = {}) {
  const directory = await temporaryDirectory(t);
  const config = validateConfig({ ...settings, ...options });
  const pi = {
    ask({ input, deadline }) {
      prompts.push(input);
      return answer(input, deadline);
    }
  };
  const { server, drain } = createBot(config, directory, pi);
  const url = await listenOnLoopback(t, server);
  const replies = [];
  const prompts = [];
  const calls = stubFetch(t, (url, init) => {
    if (url.includes("/member/")) {
      const displayName = url.endsWith("U1") ? "Alice" : "Bob";
      return Response.json({ displayName });
    }
    const reply = JSON.parse(init.body);
    replies.push(reply);
    return lineReply(reply);
  });
  async function submit(...events) {
    const response = await post(url, JSON.stringify({ events }));
    assert.equal(response.status, 200);
  }
  return {
    url, server, drain, calls, replies, prompts, submit,
    path: join(directory, "sessions/G1/meta.jsonl"),
    async send(...events) {
      await submit(...events);
      await drain();
    },
    ids: (group = "G1") => readMetadata(directory, group)
  };
}
