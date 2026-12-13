import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { it } from "node:test";
import { handleMessage } from "../src/message-handler.js";
import { createPi } from "../src/pi.js";
import { messageReceived } from "../src/webhook.js";
import {
  botMention, groupMessage, settings, silenceConsoleError, stubFetch,
  temporaryDirectory
} from "./support/fakes.js";

const request = { groupId: "G1", input: "private input", deadline: 55000 };

it("uses isolated print args, stdin and complete UTF-8 output", async t => {
  const { pi, directory, version, nextLaunch } = await setup(t);
  const result = pi.ask(request);
  const print = await nextLaunch();
  const cwd = join(directory, "work");
  assert.equal((await stat(cwd)).mode & 0o777, 0o700);
  assert.deepEqual(version.args, ["--offline", "--version"]);
  assert.equal(version.options.cwd, cwd);
  assert.equal(print.cmd, "pi");
  assert.deepEqual(print.options, {
    cwd, stdio: ["pipe", "pipe", "ignore"], detached: true
  });
  const prompt = new URL("../prompts/translator.md", import.meta.url);
  assert.deepEqual(print.args, [
    "--print", "--offline", "--no-tools", "--no-extensions", "--no-mcp",
    "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-themes",
    "--no-approve", "--append-system-prompt", "", "--model", settings.model,
    "--session", join(directory, "sessions/G1/session.jsonl"),
    "--system-prompt", await readFile(prompt, "utf8")
  ]);
  assert.equal(print.stdin.read().toString(), request.input);
  assert.ok(print.stdin.writableEnded);
  const bytes = Buffer.from("  你好\n  world\n");
  print.stdout.write(bytes.subarray(0, 3));
  print.exit(0);
  print.close(bytes.subarray(3));
  assert.equal(await result, "你好\n  world");
});

it("rejects missing and blank prompts before starting Pi", async t => {
  const directory = await temporaryDirectory(t);
  const src = join(directory, "src");
  await cp(new URL("../src", import.meta.url), src, { recursive: true });
  const copy = await import(join(src, "pi.js"));
  const launch = t.mock.fn();
  const start = () => copy.createPi(directory, settings.model, launch);
  await assert.rejects(start, /translator.md/);
  await mkdir(join(directory, "prompts"));
  await writeFile(join(directory, "prompts/translator.md"), "  \n");
  await assert.rejects(start, /translator.md/);
  assert.equal(launch.mock.callCount(), 0);
});

it("bounds startup and refuses a late successful version", async t => {
  const { child, startup } = await pendingProbe(t);
  t.mock.timers.tick(5000);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  child.complete(0, "private version");
  await assert.rejects(startup, /Pi unavailable/);
});

it("bounds the version probe when stdout outlives Pi", async t => {
  const { child, startup } = await pendingProbe(t);
  child.stdout.write("1.10.0");
  child.exit(0);
  t.mock.timers.tick(5000);
  await assert.rejects(startup, /Pi unavailable/);
  assert.ok(child.stdout.destroyed);
  assert.deepEqual(child.signals, []);
});

it("charges session preparation against the launch deadline", async t => {
  const { pi, launches } = await setup(t);
  const result = pi.ask(request);
  t.mock.timers.tick(request.deadline);
  assert.equal(await result, null);
  assert.equal(launches.length, 0);
});

it("rejects output closed at the cutoff before the timer runs", async t => {
  const { pi, nextLaunch, log } = await setup(t);
  const result = pi.ask(request);
  const child = await nextLaunch();
  t.mock.timers.setTime(request.deadline);
  child.complete(0, "private answer");
  assert.equal(await result, null);
  assert.deepEqual(child.signals, []);
  assert.deepEqual(log.mock.calls[0].arguments, ["Pi failed:", "timeout"]);
});

it("on timeout waits for the writer but not inherited pipes", async t => {
  const { pi, nextLaunch, log } = await setup(t);
  const result = pi.ask(request);
  const child = await nextLaunch();
  child.stdout.write("private partial");
  t.mock.timers.tick(55000);
  assert.ok(child.stdin.destroyed && child.stdout.destroyed);
  const settled = t.mock.fn();
  result.then(settled);
  await Promise.resolve();
  assert.equal(settled.mock.callCount(), 0);
  child.exit(0);
  assert.equal(await result, null);
  child.close();
  t.mock.timers.tick(1000);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(log.mock.callCount(), 1);
});

for (const { name, code, output, stream, reason } of [
  { name: "partial", code: 1, output: "private partial", reason: "exit 1" },
  { name: "blank", code: 0, output: "  \n ", reason: "empty answer" },
  { name: "terminated", code: null, output: "private", reason: "terminated" },
  { name: "broken input", stream: "stdin", reason: "input error" },
  { name: "broken output", stream: "stdout", reason: "output error" }
]) {
  it(`rejects ${name} and logs only the failure category`, async t => {
    const { pi, nextLaunch, log } = await setup(t);
    const result = pi.ask(request);
    const child = await nextLaunch();
    if (stream) {
      child[stream].emit("error", new Error("private stream"));
      child.complete(0, "private answer");
    } else {
      child.complete(code, output);
    }
    assert.equal(await result, null);
    assert.deepEqual(log.mock.calls.map(c => c.arguments), [
      ["Pi failed:", reason]
    ]);
  });
}

it("discards arbitrary spawn diagnostics", async t => {
  const { pi, log } = await setup(t, () => {
    throw new Error("private spawn diagnostic");
  });
  assert.equal(await pi.ask(request), null);
  assert.deepEqual(log.mock.calls.map(c => c.arguments), [
    ["Pi failed:", "spawn failed"]
  ]);
});

it("warns the sender of a direct request when spawn fails", async t => {
  const child = new EventEmitter();
  const runtime = await setup(t, () => {
    queueMicrotask(() => child.emit("error", new Error("private EMFILE")));
    return child;
  });
  const calls = stubFetch(t, () => Response.json({}));
  await handleMessage(messageReceived(botMention("@Bot help"), 0), runtime);
  assert.deepEqual(JSON.parse(calls[1].init.body).messages, [{
    type: "text", quoteToken: "quote-@Bot help",
    text: "⚠️ Sorry, I couldn't answer that right now."
  }]);
  child.emit("close", -1);
  t.mock.timers.tick(55000);
  assert.equal(runtime.log.mock.callCount(), 1);
  assert.doesNotMatch(runtime.log.mock.calls[0].arguments.join(" "), /private/);
});

it("charges lookup time and rejects late success", async t => {
  const runtime = await setup(t);
  const { launches } = runtime;
  const calls = stubFetch(t, url => {
    if (url.includes("/member/")) t.mock.timers.tick(4000);
    return Response.json({ displayName: "Alice" });
  });
  t.mock.timers.tick(50000);
  const text = "@Bot private\n世界  \n";
  const event = messageReceived(botMention(text), 0);
  const job = handleMessage(event, runtime);
  const child = await runtime.nextLaunch();
  assert.equal(child.stdin.read().toString(),
    `---\nsender: "Alice"\nto: you\n---\n${text}`);
  t.mock.timers.tick(999);
  assert.deepEqual(child.signals, []);
  t.mock.timers.tick(1);
  assert.deepEqual(child.signals, ["SIGTERM"]);
  assert.equal(calls.length, 1);
  child.complete(0, "private late answer");
  await job;
  assert.equal(launches.length, 1);
  const { messages } = JSON.parse(calls[1].init.body);
  assert.deepEqual(messages, [{
    type: "text", quoteToken: `quote-${text}`,
    text: "⚠️ Sorry, I couldn't answer that right now."
  }]);
});

it("does not launch after lookup consumes the remaining budget", async t => {
  const runtime = await setup(t);
  const calls = stubFetch(t, () => {
    t.mock.timers.tick(5000);
    return Response.json({});
  });
  t.mock.timers.tick(51000);
  await handleMessage(messageReceived(groupMessage("ordinary"), 0), runtime);
  assert.equal(runtime.launches.length, 0);
  assert.equal(calls.length, 1);
});

it("suppresses the warning if Pi exits at the reply cutoff", async t => {
  const runtime = await setup(t);
  const calls = stubFetch(t, () => Response.json({}));
  const event = messageReceived(botMention("@Bot private"), 0);
  const job = handleMessage(event, runtime);
  const child = await runtime.nextLaunch();
  assert.match(child.stdin.read().toString(), /\nto: you\n---\n@Bot private$/);
  t.mock.timers.tick(55000);
  t.mock.timers.tick(5000);
  child.complete(null);
  await job;
  assert.equal(calls.length, 1);
});

it("forced shutdown stops all groups and blocks new launches", async t => {
  const { pi, launches, nextLaunch } = await setup(t);
  const first = pi.ask(request);
  const a = await nextLaunch();
  const second = pi.ask({ ...request, groupId: "G2" });
  const b = await nextLaunch();
  pi.stop();
  assert.equal(await pi.ask({ ...request, groupId: "G3" }), null);
  assert.equal(launches.length, 2);
  a.complete(0, "late answer");
  t.mock.timers.tick(1000);
  assert.deepEqual(a.signals, ["SIGTERM"]);
  assert.deepEqual(b.signals, ["SIGTERM", "SIGKILL"]);
  b.complete(null);
  assert.deepEqual(await Promise.all([first, second]), [null, null]);
});

async function pendingProbe(t) {
  const directory = await temporaryDirectory(t);
  silenceConsoleError(t);
  const started = Promise.withResolvers();
  const child = fakeChild();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const startup = createPi(directory, settings.model, () => {
    started.resolve();
    return child;
  });
  await started.promise;
  return { child, startup };
}

async function setup(t, launchModel = fakeChild) {
  const directory = await temporaryDirectory(t);
  const log = silenceConsoleError(t);
  const launches = [];
  const started = new EventEmitter();
  const version = fakeChild();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const pi = await createPi(directory, settings.model, (cmd, args, options) => {
    if (args.includes("--version")) {
      queueMicrotask(() => version.complete(0, "1.10.0"));
      return Object.assign(version, { cmd, args, options });
    }
    const child = Object.assign(launchModel(), { cmd, args, options });
    launches.push(child);
    started.emit("launch", child);
    return child;
  });
  async function nextLaunch() {
    const [child] = await once(started, "launch");
    return child;
  }
  return { directory, pi, version, launches, log, nextLaunch };
}

function fakeChild() {
  return Object.assign(new EventEmitter(), {
    pid: 1, stdin: new PassThrough(), stdout: new PassThrough(), signals: [],
    kill(signal) { this.signals.push(signal); },
    exit(code) {
      this.exitCode = code;
      this.emit("exit", code);
    },
    close(text = "") {
      this.stdout.end(text);
      this.emit("close", this.exitCode);
    },
    complete(code, text) {
      this.exit(code);
      this.close(text);
    }
  });
}
