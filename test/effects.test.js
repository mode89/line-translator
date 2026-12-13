import assert from "node:assert/strict";
import { it } from "node:test";
import { execute } from "../src/effects.js";
import {
  modelAnswer, settings, silenceConsoleError, stubFetch
} from "./support/fakes.js";

it("distinguishes service silence from failure", async t => {
  silenceConsoleError(t);
  const effect = {
    type: "answerServiceMessage",
    conversation: [{ id: "1", sender: "Alice", text: "help", isService: true }]
  };
  let response = modelAnswer("NO_RESPONSE");
  stubFetch(t, () => response);
  assert.deepEqual(await execute(effect, settings), {
    type: "silenceRequested"
  });
  response = new Response(null, { status: 500 });
  assert.deepEqual(await execute(effect, settings), { type: "answerFailed" });
});

it("reports a rejected normal reply as a delivery failure", async t => {
  silenceConsoleError(t);
  stubFetch(t, () => new Response(null, { status: 400 }));
  const effect = { type: "sendReply", replyToken: "token", text: "hola" };
  assert.deepEqual(await execute(effect, settings), { type: "replyFailed" });
});

it("ends fallback delivery whether LINE accepts or rejects it", async t => {
  silenceConsoleError(t);
  const effect = { type: "sendFallback", replyToken: "token" };
  let status = 200;
  stubFetch(t, () => new Response(null, { status }));
  assert.equal(await execute(effect, settings), null);
  status = 400;
  assert.equal(await execute(effect, settings), null);
});

it("rejects unknown effects", async () => {
  const result = execute({ type: "unexpected" }, settings);
  await assert.rejects(result, /Unknown effect/);
});
