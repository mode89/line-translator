import assert from "node:assert/strict";
import { text } from "node:stream/consumers";
import { mock } from "node:test";

// Advance only shutdown timers, not the already armed 55-second answer timer.
process.once("SIGUSR2", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  console.log("Pi pending");
  const pid = Number(await text(process.stdin));
  process.once("exit", () => {
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  });
  mock.timers.tick(88_000);
  mock.timers.tick(1000);
  // Restore clearTimeout for the real answer timer before Pi exits.
  mock.timers.reset();
});

globalThis.fetch = async () => Response.json({ displayName: "Alice" });
