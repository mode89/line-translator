import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { readMetadata } from "../src/storage.js";
import {
  groupMessage, post, settings, temporaryDirectory
} from "./support/fakes.js";

const launcher = fileURLToPath(new URL("../scripts/serve", import.meta.url));
const holdReply = new URL("./support/pending-reply.js", import.meta.url);
const holdPi = new URL("./support/pending-pi.js", import.meta.url);

describe("scripts/serve", { timeout: 15000 }, () => {
  it("rejects missing, broken and invalid configuration safely", async t => {
    for (const config of [undefined, "{private", '{"port":"private"}']) {
      const bot = await launch(t, config);
      assert.equal(await bot.exit, 1);
      assert.match(bot.errors(), /config.json/);
      assert.doesNotMatch(bot.errors(), /private/);
    }
  });

  it("fails startup without Pi on PATH", async t => {
    const bot = await launch(t, JSON.stringify(settings), { missingPi: true });
    assert.equal(await bot.exit, 1);
    assert.match(bot.errors(), /Pi unavailable/);
  });

  for (const signal of ["SIGINT", "SIGTERM"]) {
    it(`reaps a pending version probe on ${signal}`, async t => {
      const probe = `#!${process.execPath}
const { writeFileSync } = require("node:fs");
const guard = setTimeout(() => process.exit(1), 2000);
process.on("SIGTERM", () => {
  clearTimeout(guard);
  writeFileSync("stopped", String(process.pid));
});
console.log("1.10.0");
process.kill(process.ppid, "${signal}");
`;
      const bot = await launch(t, JSON.stringify(settings), { probe });
      assert.equal(await bot.exit, 0);
      const file = join(bot.directory, "work/stopped");
      const pid = Number(await readFile(file, "utf8"));
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      assert.doesNotMatch(bot.errors(), /Startup failed/);
    });
  }

  it("runs outside the checkout and reports a busy port", async t => {
    const port = await freePort();
    const config = JSON.stringify({ ...settings, port });
    const bot = await launch(t, config);
    await bot.wait(/Listening/);
    const response = await post(`http://127.0.0.1:${port}`, '{"events":[]}');
    assert.equal(response.status, 200);
    const other = await launch(t, config);
    assert.equal(await other.exit, 1);
    assert.match(other.errors(), /EADDRINUSE/);
    bot.child.kill("SIGINT");
    assert.equal(await bot.exit, 0);
  });

  it("drains pending work on SIGTERM before exiting", async t => {
    const bot = await pendingReplyOnSigterm(t);
    await finishReply(bot);
  });

  it("drains active Pi work on terminal Ctrl+C", async t => {
    if (process.platform === "win32") return t.skip("POSIX process groups");
    const bot = await submitMessage(t, {
      model: `process.kill(-process.ppid, "SIGINT");
              setImmediate(() => console.log("Hello"));`
    });
    await bot.wait(/Reply pending/);
    await finishReply(bot);
  });

  it("reaps active Pi on forced shutdown", { timeout: 5000 }, async t => {
    const bot = await submitMessage(t, {
      preload: holdPi,
      model: `
        process.on("SIGTERM", () => {});
        setTimeout(() => process.exit(1), 10000);
        require("node:fs").writeFileSync("pid", String(process.pid));
        process.kill(process.ppid, "SIGUSR2");`
    });
    await bot.wait(/Pi pending/);
    const pid = Number(await readFile(join(bot.directory, "work/pid"), "utf8"));
    t.after(() => {
      try { process.kill(pid, "SIGKILL"); } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    });
    bot.child.kill("SIGTERM");
    await bot.wait(/Shutting down/);
    bot.child.stdin.end(String(pid));
    await bot.wait(/Shutdown complete/);
    assert.equal(await bot.exit, 0);
    assert.match(bot.errors(),
      /Pi failed: id=123 elapsed=\d+ms reason=shutdown/);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  });

  it("forces exit at 90 seconds with a pending request", async t => {
    const bot = await pendingReplyOnSigterm(t);
    bot.child.stdin.write("deadline");
    await bot.wait(/Before deadline/);
    assert.equal(await bot.exit, 1);
    assert.match(bot.errors(), /deadline/);
  });
});

async function submitMessage(t, { preload = holdReply, model } = {}) {
  const port = await freePort();
  const config = JSON.stringify({ ...settings, port });
  const bot = await launch(t, config, { preload, model });
  await bot.wait(/Listening/);
  const events = [groupMessage("private")];
  events[0].message.id = "123";
  const url = `http://127.0.0.1:${port}`;
  assert.equal((await post(url, JSON.stringify({ events }))).status, 200);
  return { ...bot, url };
}

async function pendingReplyOnSigterm(t) {
  const bot = await submitMessage(t);
  await bot.wait(/^Message received: id=123$/);
  await bot.wait(/^Pi started: id=123 elapsed=\d+ms$/);
  await bot.wait(/^Answer received: id=123 elapsed=\d+ms$/);
  await bot.wait(/Reply pending/);
  bot.child.kill("SIGTERM");
  await bot.wait(/Shutting down/);
  await assert.rejects(post(bot.url, '{"events":[]}'));
  return bot;
}

async function finishReply(bot) {
  bot.child.stdin.write("answer");
  await bot.wait(/Shutdown complete/);
  assert.equal(await bot.exit, 0);
  assert.deepEqual(await readMetadata(bot.directory, "G1"), ["123"]);
  assert.doesNotMatch(bot.errors(), /private|Hello/);
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  return port;
}

async function launch(t, config, { preload, missingPi, probe, model } = {}) {
  const home = await temporaryDirectory(t);
  const directory = join(home, ".local/share/line-translator");
  await mkdir(directory, { recursive: true });
  if (config) await writeFile(join(directory, "config.json"), config);
  await symlink(process.execPath, join(home, "node"));
  if (!missingPi) {
    await writeFile(join(home, "pi"), probe ?? `#!${process.execPath}
process.stdin.resume();
process.stdin.on("end", () => {
  if (process.argv.includes("--version")) return console.log("1.10.0");
  ${model ?? 'console.log("Hello");'}
});
`, { mode: 0o700 });
  }
  const child = spawn(launcher, [], {
    // Give the test bot its own foreground group for simulated Ctrl+C.
    detached: process.platform !== "win32",
    cwd: home,
    env: {
      HOME: home, PATH: home, PI_CODING_AGENT_DIR: join(home, "agent"),
      NODE_OPTIONS: preload ? `--import=${preload}` : ""
    }
  });
  t.after(() => child.kill("SIGKILL"));
  let errors = "";
  child.stderr.on("data", data => { errors += data; });
  const output = createInterface({ input: child.stdout });
  const lines = output[Symbol.asyncIterator]();
  return {
    child, directory, errors: () => errors,
    exit: once(child, "close").then(([code]) => code),
    async wait(pattern) {
      while (true) {
        const { done, value } = await lines.next();
        if (done) assert.fail(`Missing ${pattern} before exit: ${errors}`);
        if (pattern.test(value)) return;
      }
    }
  };
}
