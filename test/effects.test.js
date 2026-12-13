import assert from "node:assert/strict";
import { it } from "node:test";
import { execute } from "../src/effects.js";
import { silenceConsoleError, stubFetch } from "./support/fakes.js";

it("distinguishes exact silence from failure and ordinary text", async () => {
  for (const [answer, event] of [
    ["NO_RESPONSE", { type: "silenceRequested" }],
    [null, { type: "answerFailed" }],
    ["NO_RESPONSE!", { type: "answerReceived", text: "NO_RESPONSE!" }]
  ]) {
    const pi = { ask: () => answer };
    assert.deepEqual(await execute({ type: "askPi" }, { pi }), event);
  }
});

it("reports a rejected normal reply as a delivery failure", async t => {
  silenceConsoleError(t);
  const calls = stubFetch(t, () => new Response(null, { status: 400 }));
  const effect = {
    type: "sendReply", replyToken: "token", text: "hola",
    deadline: Date.now() + 5000
  };
  assert.deepEqual(await execute(effect, {}), { type: "replyFailed" });
  assert.equal(calls.length, 1);
});

for (const now of [55000, 59999, 60000]) {
  it(`checks each delivery against the reply cutoff at ${now}`, async t => {
    silenceConsoleError(t);
    t.mock.method(Date, "now", () => now);
    const calls = stubFetch(t, () => new Response(null, {
      status: now === 59999 ? 400 : 200
    }));
    const delivery = {
      replyToken: "token", text: "from effect", deadline: 60000
    };
    const fallback = { type: "sendFallback", ...delivery };
    assert.equal(await execute(fallback, {}), null);
    assert.equal(calls.length, now < 60000 ? 1 : 0);
    if (calls.length) {
      const { messages } = JSON.parse(calls[0].init.body);
      assert.equal(messages[0].text, delivery.text);
    }
    const reply = { type: "sendReply", ...delivery };
    assert.deepEqual(await execute(reply, {}), {
      type: now === 55000 ? "replyAccepted" : "replyFailed"
    });
    assert.equal(calls.length, now < 60000 ? 2 : 0);
  });
}

it("rejects unknown effects", async () => {
  await assert.rejects(execute({ type: "unexpected" }, {}), /Unknown effect/);
});
