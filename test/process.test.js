import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  groupMessage, post, settings, temporaryDirectory
} from "./support/fakes.js";

const launcher = fileURLToPath(new URL("../scripts/serve", import.meta.url));
const provider = new URL("./support/pending-model.js", import.meta.url);

describe("scripts/serve", { timeout: 15000 }, () => {
  it("rejects missing, broken and invalid configuration safely", async t => {
    for (const config of [undefined, "{private", '{"port":"private"}']) {
      const bot = await launch(t, config);
      assert.equal(await bot.exit, 1);
      assert.match(bot.errors(), /config.json/);
      assert.doesNotMatch(bot.errors(), /private/);
    }
  });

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
    const bot = await shuttingDown(t);
    bot.child.stdin.write("answer");
    assert.equal(await bot.exit, 0);
    const path = join(bot.directory, "history/G1.jsonl");
    assert.equal(JSON.parse(await readFile(path, "utf8")).reply, "Hello");
    assert.doesNotMatch(bot.errors(), /private|Hello/);
  });

  it("forces exit at 60 seconds with a pending request", async t => {
    const bot = await shuttingDown(t);
    bot.child.stdin.write("deadline");
    await bot.wait(/Before deadline/);
    assert.equal(await bot.exit, 1);
    assert.match(bot.errors(), /deadline/);
  });
});

async function shuttingDown(t) {
  const port = await freePort();
  const config = JSON.stringify({ ...settings, port });
  const bot = await launch(t, config, { pendingModel: true });
  await bot.wait(/Listening/);
  const events = [groupMessage("private")];
  const url = `http://127.0.0.1:${port}`;
  assert.equal((await post(url, JSON.stringify({ events }))).status, 200);
  await bot.wait(/Model pending/);
  bot.child.kill("SIGTERM");
  await bot.wait(/Shutting down/);
  await assert.rejects(post(url, '{"events":[]}'));
  return bot;
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  return port;
}

async function launch(t, config, { pendingModel = false } = {}) {
  const home = await temporaryDirectory(t);
  const directory = join(home, ".local/share/line-translator");
  await mkdir(directory, { recursive: true });
  if (config) await writeFile(join(directory, "config.json"), config);
  const child = spawn(launcher, [], {
    cwd: home,
    env: {
      HOME: home, PATH: process.env.PATH,
      NODE_OPTIONS: pendingModel ? `--import=${provider}` : ""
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
