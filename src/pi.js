import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { prepareSessionPath, prepareWorkDirectory } from "./storage.js";

export const PI_ESCALATION_MS = 1000;
const translator = new URL("../prompts/translator.md", import.meta.url);
const isolation = [
  "--offline", "--no-tools", "--no-extensions", "--no-mcp", "--no-skills",
  "--no-prompt-templates", "--no-context-files", "--no-themes", "--no-approve",
  // A real empty argument suppresses Pi's personal append instructions.
  "--append-system-prompt", ""
];

// Returns null if a shutdown signal cancels initialization during the probe.
export async function createPi(directory, model, launch = spawn) {
  const prompt = await readFile(translator, "utf8").catch(() => "");
  if (!prompt.trim()) throw new Error("Missing or empty prompts/translator.md");
  const cwd = await prepareWorkDirectory(directory);
  const processes = createPiProcesses(cwd, launch);
  if (!await probeVersion(processes)) return null;

  return {
    // Nonempty trimmed output (including NO_RESPONSE), or null on failure.
    async ask({ groupId, input, deadline }, log) {
      const session = await prepareSessionPath(directory, groupId);
      return processes.run([
        "--print", ...isolation, "--model", model, "--session", session,
        "--system-prompt", prompt
      ], input, deadline, log);
    },
    stop: processes.stop
  };
}

async function probeVersion({ run, stop }) {
  let cancelled = false;
  function cancelProbe() {
    cancelled = true;
    stop();
  }
  // Only intercept startup signals while there is a child to reap.
  process.on("SIGINT", cancelProbe);
  process.on("SIGTERM", cancelProbe);
  try {
    const deadline = Date.now() + 5000;
    const version = await run(["--offline", "--version"], "", deadline);
    if (cancelled) return false;
    if (!version) {
      throw new Error("Pi unavailable: check pi --offline --version on PATH");
    }
    return true;
  } finally {
    process.off("SIGINT", cancelProbe);
    process.off("SIGTERM", cancelProbe);
  }
}

function createPiProcesses(cwd, launch) {
  const activeCancellations = new Set();
  let stopping = false;
  return { run, stop };

  // Block new launches and cancel active children; their jobs await exit.
  function stop() {
    stopping = true;
    for (const cancel of activeCancellations) cancel("shutdown");
  }

  function run(args, input, deadline, log) {
    function failure(reason) {
      if (log) log.error("Pi failed", reason);
      else console.error("Pi failed:", reason);
      return null;
    }

    if (stopping) return failure("shutdown");
    if (Date.now() >= deadline) return failure("expired before launch");
    let child;
    try {
      child = launch("pi", args, {
        cwd, stdio: ["pipe", "pipe", "ignore"],
        // Let the bot drain active requests on Ctrl+C instead of killing Pi.
        detached: true
      });
    } catch {
      return failure("spawn failed");
    }
    return new Promise(resolve => {
      let output = "";
      let cancellationReason, escalation;
      let exited = false;
      activeCancellations.add(cancel);
      const remaining = deadline - Date.now();
      const timeout = setTimeout(() => cancel("timeout"), remaining);
      child.on("error", () => cancel("process error"));
      // Wait for close for full output, but only writer exit on cancellation.
      child.once("exit", () => {
        exited = true;
        if (cancellationReason) finish();
      });
      child.once("close", finish);
      child.stdin?.on("error", () => cancel("input error"));
      child.stdout?.on("error", () => cancel("output error"));
      if (!child.pid || !child.stdin || !child.stdout) {
        return cancel("spawn failed");
      }
      child.once("spawn", () => log?.info("Pi started"));
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", chunk => { output += chunk; });
      child.stdin.end(input);

      function cancel(reason) {
        if (cancellationReason || !activeCancellations.has(cancel)) return;
        cancellationReason = reason;
        // Descendants can keep inherited pipes open after Pi exits.
        child.stdin?.destroy();
        child.stdout?.destroy();
        if (!child.pid || exited) return finish();
        escalation = setTimeout(() => child.kill("SIGKILL"), PI_ESCALATION_MS);
        child.kill("SIGTERM");
      }

      function finish(code) {
        if (!activeCancellations.delete(cancel)) return;
        clearTimeout(timeout);
        clearTimeout(escalation);
        if (cancellationReason) return resolve(failure(cancellationReason));
        if (Date.now() >= deadline) return resolve(failure("timeout"));
        if (code === null) return resolve(failure("terminated"));
        if (code !== 0) return resolve(failure(`exit ${code}`));
        resolve(output.trim() || failure("empty answer"));
      }
    });
  }
}
