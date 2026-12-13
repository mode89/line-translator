import { once } from "node:events";
import { mock } from "node:test";
import { modelAnswer } from "./fakes.js";

// Advance the child process clock without waiting a minute per test.
mock.timers.enable({ apis: ["setTimeout"] });

globalThis.fetch = async url => {
  if (url.includes("/member/")) return Response.json({ displayName: "Alice" });
  if (url.startsWith("https://openrouter.ai/")) {
    console.log("Model pending");
    const [command] = await once(process.stdin, "data");
    process.stdin.pause();
    switch (String(command)) {
      case "answer":
        return modelAnswer("Hello");
      case "deadline":
        mock.timers.tick(59_999);
        console.log("Before deadline");
        mock.timers.tick(1);
        throw new Error("Expected shutdown at 60 seconds");
      default:
        throw new Error("Unknown pending-model command");
    }
  }
  return Response.json({});
};
