import { once } from "node:events";
import { mock } from "node:test";

// Advance the child process clock without waiting a minute per test.
mock.timers.enable({ apis: ["setTimeout"] });

globalThis.fetch = async url => {
  if (url.includes("/member/")) return Response.json({ displayName: "Alice" });
  console.log("Reply pending");
  const [command] = await once(process.stdin, "data");
  process.stdin.pause();
  if (String(command) === "deadline") {
    mock.timers.tick(89_999);
    console.log("Before deadline");
    mock.timers.tick(1);
    throw new Error("Expected shutdown at 90 seconds");
  }
  return Response.json({});
};
