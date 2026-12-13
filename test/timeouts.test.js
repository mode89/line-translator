import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fetchGroupMemberName, replyToLine } from "../src/line.js";
import { askModel } from "../src/openrouter.js";
import { silenceConsoleError, stubFetch } from "./support/fakes.js";

it("aborts stalled LINE and OpenRouter requests", async t => {
  const errors = silenceConsoleError(t);
  const timeoutMsBySignal = new Map();
  t.mock.method(AbortSignal, "timeout", ms => {
    const controller = new AbortController();
    timeoutMsBySignal.set(controller.signal, ms);
    queueMicrotask(() => controller.abort());
    return controller.signal;
  });
  const calls = stubFetch(t, (url, { signal }) =>
    sleep(1000, new Response(), { signal }));

  assert.equal(await fetchGroupMemberName("token", "G1", "U1"), "Unknown");
  assert.equal(await replyToLine("token", "reply", "private"), null);
  const answer = await askModel([], { apiKey: "key", modelSetting: "model" });
  assert.equal(answer, null);
  const timeouts = calls.map(({ init }) => timeoutMsBySignal.get(init.signal));
  assert.deepEqual(timeouts, [5000, 5000, 30_000]);
  assert.equal(errors.mock.callCount(), 3);
});
