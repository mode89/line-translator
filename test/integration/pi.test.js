import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { handleMessage } from "../../src/message-handler.js";
import { readMetadata } from "../../src/storage.js";
import { createPi } from "../../src/pi.js";
import { messageReceived } from "../../src/webhook.js";
import {
  botMention, groupMessage, silenceConsoleError, stubFetch, temporaryDirectory
} from "../support/fakes.js";

const extension = fileURLToPath(new URL("./faux.js", import.meta.url));
const translator = new URL("../../prompts/translator.md", import.meta.url);

it("resumes isolated groups independently of delivery success", async t => {
  const log = silenceConsoleError(t);
  const { directory, pi, run, children } = await isolatedPi(t);
  const replies = [];
  stubFetch(t, (url, init) => {
    if (url.includes("/member/")) return Response.json({ displayName: "A" });
    replies.push(JSON.parse(init.body).messages[0]);
    return new Response(null, { status: replies.length === 1 ? 400 : 200 });
  });
  async function send(message, response) {
    const event = messageReceived(message, Date.now());
    const trace = await run({ text: response }, () =>
      handleMessage(event, { pi, directory, token: "fake" }));
    assert.equal(trace.model, "faux/faux-1");
    const instructions = await readFile(translator, "utf8");
    assert.ok(trace.prompt.includes(instructions.trim()));
    assert.match(trace.prompt, /`to: you`/);
    assert.doesNotMatch(trace.prompt, /personal marker/);
    assert.deepEqual(trace.tools, []);
    return trace.turns;
  }
  const first = '---\nsender: "A"\n---\nこんにちは\n---\n世界';
  const greeting = groupMessage("こんにちは\n---\n世界  ");
  assert.deepEqual(await send(greeting, "Hello\nworld"), [first]);
  assert.ok((await stat(join(directory, "sessions/G1/session.jsonl"))).size);
  assert.deepEqual(await readMetadata(directory, "G1"), []);
  const text = "help @Bot";
  const addressed = '---\nsender: "A"\nto: you\n---\nhelp @Bot';
  const history = [first, "Hello\nworld", addressed];
  assert.deepEqual(await send(botMention(text), "error"), history);
  const typed = groupMessage(text);
  typed.message.id = "typed";
  assert.deepEqual(await send(typed, "NO_RESPONSE"), [
    ...history, "error", '---\nsender: "A"\n---\nhelp @Bot'
  ]);
  const other = groupMessage("other", "U1", "G2");
  assert.deepEqual(await send(other, "NO_RESPONSE"),
    ['---\nsender: "A"\n---\nother']);
  assert.deepEqual(await readMetadata(directory, "G1"),
    ["id-help @Bot", "typed"]);
  assert.deepEqual(await readMetadata(directory, "G2"), ["id-other"]);
  assert.deepEqual(replies.map(r => r.text), ["Hello\nworld", "error"]);
  assert.equal(children.length, 4);
  assert.equal(log.mock.callCount(), 1);
});

it("rejects empty, failed, partial and stalled print results", async t => {
  const { pi, run, children } = await isolatedPi(t);
  for (const [scenario, reason, exitCode] of [
    ["empty", "empty answer", 0],
    ["error", "exit 1", 1],
    ["partial", "exit 1", 1],
    ["stall", "timeout", null]
  ]) {
    await t.test(scenario, async t => {
      const log = silenceConsoleError(t);
      const deadline = Date.now() + (scenario === "stall" ? 4000 : 15000);
      await run({ scenario }, async () => {
        const result = await pi.ask({
          groupId: scenario, input: "private input", deadline
        });
        assert.equal(result, null);
      });
      const child = children.at(-1);
      assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
      assert.equal(child.exitCode, exitCode);
      if (scenario === "partial") assert.match(child.output, /private partial/);
      assert.deepEqual(log.mock.calls.map(c => c.arguments), [
        ["Pi failed:", reason]
      ]);
    });
  }
});

async function isolatedPi(t) {
  const directory = await temporaryDirectory(t);
  const agent = join(directory, "agent");
  await mkdir(agent);
  for (const file of ["AGENTS.md", "APPEND_SYSTEM.md", "SYSTEM.md"]) {
    await writeFile(join(agent, file), "personal marker");
  }
  const env = {
    PATH: process.env.PATH, HOME: directory, PI_CODING_AGENT_DIR: agent,
    TMPDIR: directory
  };
  const children = [];
  const pi = await createPi(directory, "faux/faux-1", (cmd, args, options) => {
    const print = args.includes("--print");
    const argv = print ? [...args, "-e", extension] : args;
    const child = spawn(cmd, argv, { ...options, env });
    if (print) {
      children.push(child);
      child.output = "";
      child.stdout.on("data", chunk => { child.output += chunk; });
    }
    return child;
  });
  return {
    pi, children, directory,
    async run(response, invoke) {
      env.FAUX_RESPONSE = JSON.stringify(response);
      env.TRACE = join(directory, `trace-${children.length}`);
      await invoke();
      return JSON.parse(await readFile(env.TRACE, "utf8"));
    }
  };
}
