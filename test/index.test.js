import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { validateConfig } from "../src/config.js";
import { createBot } from "../src/index.js";
import { createWebhookServer } from "../src/server.js";
import {
  groupMessage, modelAnswer, post, responseWithBrokenBody, settings, sign,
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
    await bot.send(event);
    assert.equal(bot.replies.length, 1);
  });

  it("quotes translations and stores only the text LINE received", async t => {
    const answer = "x".repeat(4999) + "😀";
    const bot = await listen(t, { answer: () => modelAnswer(answer) });
    await bot.send(groupMessage("こんにちは"));
    assert.match(bot.prompts[0][0].content, /^You translate messages/);
    const text = answer.slice(0, 4999);
    assert.deepEqual(bot.replies, [{
      replyToken: "reply-こんにちは",
      messages: [{ type: "text", text, quoteToken: "quote-こんにちは" }]
    }]);
    assert.deepEqual(await bot.history(), [
      { id: "id-こんにちは", sender: "Alice", text: "こんにちは", reply: text }
    ]);
  });

  it("handles missing user IDs and quote tokens", async t => {
    const bot = await listen(t);
    const event = groupMessage("hi");
    delete event.source.userId;
    delete event.message.quoteToken;
    await bot.send(event);
    assert.equal(bot.calls.some(call => call.url.includes("/member/")), false);
    assert.equal(bot.prompts[0].at(-1).content, "Unknown: hi");
    assert.deepEqual(bot.replies[0].messages, [{ type: "text", text: "T" }]);
  });

  it("retains accepted replies even if LINE's body fails", async t => {
    const bot = await listen(t, {
      lineReply: () => responseWithBrokenBody(200)
    });
    const event = groupMessage("hi");
    await bot.send(event, event);
    assert.equal(bot.replies.length, 1);
    assert.equal((await bot.history())[0].reply, "T");
  });

  it("marks service messages and saves successful answers", async t => {
    const bot = await listen(t);
    await bot.send(groupMessage("． 何？"));
    const [instructions, message] = bot.prompts[0];
    assert.match(instructions.content, /^You are the translator/);
    assert.equal(message.content, "Alice (to you): 何？");
    assert.deepEqual(bot.replies[0].messages, [
      { type: "text", text: "T", quoteToken: "quote-． 何？" }
    ]);
    assert.deepEqual(await bot.history(), [{
      id: "id-． 何？", sender: "Alice", text: "何？", isService: true, reply: "T"
    }]);
  });

  it("retains deliberate silence and bounds the next prompt", async t => {
    const bot = await listen(t, {
      historyLength: 2, answer: () => modelAnswer("NO_RESPONSE")
    });
    await bot.send(...["one", "two", "three"].map(text => groupMessage(text)));
    assert.deepEqual(bot.replies, []);
    assert.deepEqual(await bot.history(), [
      { id: "id-two", sender: "Alice", text: "two" },
      { id: "id-three", sender: "Alice", text: "three" }
    ]);
    assert.deepEqual(bot.prompts[2].slice(1), [
      { role: "user", content: "Alice: two" },
      { role: "assistant", content: "NO_RESPONSE" },
      { role: "user", content: "Alice: three" }
    ]);
    await bot.send(groupMessage("one"));
    assert.equal(bot.prompts.length, 4);
  });

  it("keeps failed interactions out of storage and later prompts", async t => {
    const errors = silenceConsoleError(t);
    let modelResponse, lineStatus;
    const bot = await listen(t, {
      historyLength: 2,
      answer: () => modelResponse,
      lineReply: () => new Response("private", { status: lineStatus })
    });
    async function send(text, response, replyStatus = 200) {
      modelResponse = response;
      lineStatus = replyStatus;
      await bot.send(groupMessage(text));
    }
    await send("first", modelAnswer("one"));
    await send("second", modelAnswer("two"));
    const original = await bot.history();
    assert.equal(original.length, 2);

    await send("private", new Response("private", { status: 500 }));
    await send("empty", modelAnswer(" "));
    await send(".private", new Response("private", { status: 500 }));
    await send(".decline", modelAnswer("NO_RESPONSE"));
    await send("bad", modelAnswer("undelivered"), 400);
    assert.deepEqual(await bot.history(), original);
    const fallback = "Sorry, I couldn't answer that right now.";
    assert.deepEqual(bot.replies.map(reply => reply.messages[0].text),
      ["one", "two", fallback, fallback, "undelivered"]);
    await send("last", modelAnswer("ok"));
    assert.deepEqual(bot.prompts.at(-1).slice(1), [
      { role: "user", content: "Alice: second" },
      { role: "assistant", content: "two" },
      { role: "user", content: "Alice: last" }
    ]);
    const logs = errors.mock.calls.flatMap(call => call.arguments).join(" ");
    assert.doesNotMatch(logs, /private|undelivered|model-key|line-token/);
  });

  it("discards partial answers when OpenRouter reports failure", async t => {
    silenceConsoleError(t);
    const error = { message: "provider failed" };
    const message = { content: "partial" };
    let modelResponse = modelAnswer("old");
    const bot = await listen(t, {
      historyLength: 1, answer: () => modelResponse
    });
    await bot.send(groupMessage("first"));
    const original = await bot.history();
    assert.equal(original.length, 1);
    modelResponse = Response.json({ error, choices: [{ message }] });
    await bot.send(groupMessage("completion error"));
    modelResponse = Response.json({
      choices: [{ error, message: { content: "NO_RESPONSE" } }]
    });
    await bot.send(groupMessage("choice error"));
    modelResponse = Response.json({
      choices: [{ finish_reason: "error", message }]
    });
    await bot.send(groupMessage(".ask"));
    assert.deepEqual(bot.replies.map(reply => reply.messages[0].text),
      ["old", "Sorry, I couldn't answer that right now."]);
    assert.deepEqual(await bot.history(), original);
  });

  it("acknowledges immediately and serializes only the same group", async t => {
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    function answer(messages) {
      if (messages.at(-1).content === "Alice: first") {
        started.resolve();
        return pending.promise;
      }
      return modelAnswer("T");
    }
    const bot = await listen(t, { answer });
    const first = groupMessage("first");
    const accepted = bot.submit(first);
    await started.promise;
    await accepted;
    await bot.submit(first, groupMessage("second", "U2"));
    await bot.submit(groupMessage("other", "U2", "G2"));
    while (true) {
      try {
        assert.equal((await bot.history("G2")).length, 1);
        break;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        await sleep(10, undefined, { signal: t.signal });
      }
    }
    assert.equal(bot.prompts.length, 2);
    assert.equal(bot.replies[0].replyToken, "reply-other");
    pending.resolve(modelAnswer("Hello"));
    await bot.drain();
    assert.equal(bot.prompts.length, 3);
    assert.deepEqual(bot.prompts[2].slice(1), [
      { role: "user", content: "Alice: first" },
      { role: "assistant", content: "Hello" },
      { role: "user", content: "Bob: second" }
    ]);
    assert.deepEqual((await bot.history()).map(m => m.reply), ["Hello", "T"]);
    assert.equal(bot.calls.filter(c => c.url.includes("/member/")).length, 3);
  });

  it("uses acceptance order rather than connection order", async t => {
    const bot = await listen(t);
    const body = JSON.stringify({ events: [groupMessage("slow")] });
    const signature = sign(body);
    const slow = request(`${bot.url}/webhook`, {
      method: "POST", headers: { "x-line-signature": signature }
    });
    await new Promise(resolve => slow.write(body.slice(0, 1), resolve));
    await bot.send(groupMessage("fast"));
    slow.end(body.slice(1));
    const [response] = await once(slow, "response");
    response.resume();
    await bot.drain();
    assert.deepEqual((await bot.history()).map(m => m.text), ["fast", "slow"]);
  });

  it("skips corrupt history until repaired while other groups run", async t => {
    const errors = silenceConsoleError(t);
    const bot = await listen(t);
    await bot.send(groupMessage("first"));
    await writeFile(bot.path, "private{");
    const count = bot.calls.length;
    await bot.send(groupMessage("blocked"));
    assert.equal(bot.calls.length, count);
    assert.equal(await readFile(bot.path, "utf8"), "private{");
    const log = errors.mock.calls[0].arguments.join(" ");
    assert.match(log, /G1.jsonl.*line 1/);
    assert.doesNotMatch(log, /private/);
    await bot.send(groupMessage("other", "U2", "G2"));
    assert.equal((await bot.history("G2"))[0].text, "other");
    const edit = { id: "edited", sender: "Alice", text: "edited" };
    await writeFile(bot.path, JSON.stringify(edit));
    await bot.send(groupMessage("blocked"));
    assert.equal(bot.prompts.at(-1)[1].content, "Alice: edited");
  });
});

async function listenOnLoopback(t, server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function listen(t, {
  answer = () => modelAnswer("T"),
  lineReply = () => new Response(),
  ...options
} = {}) {
  const directory = await temporaryDirectory(t);
  const config = validateConfig({ ...settings, ...options });
  const { server, drain } = createBot(config, directory);
  const url = await listenOnLoopback(t, server);
  const replies = [];
  const prompts = [];
  const calls = stubFetch(t, (url, init) => {
    if (url.includes("/member/")) {
      const displayName = url.endsWith("U1") ? "Alice" : "Bob";
      return Response.json({ displayName });
    }
    if (url.startsWith("https://openrouter.ai/")) {
      const { messages } = JSON.parse(init.body);
      prompts.push(messages);
      return answer(messages);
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
    url, drain, calls, replies, prompts, submit,
    path: join(directory, "history/G1.jsonl"),
    async send(...events) {
      await submit(...events);
      await drain();
    },
    async history(group = "G1") {
      const path = join(directory, "history", `${group}.jsonl`);
      const contents = await readFile(path, "utf8");
      return contents.trimEnd().split("\n").map(JSON.parse);
    }
  };
}
