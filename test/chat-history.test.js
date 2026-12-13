import assert from "node:assert/strict";
import {
  mkdir, readFile, readdir, symlink, unlink, writeFile
} from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { ChatHistory } from "../src/chat-history.js";
import { temporaryDirectory } from "./support/fakes.js";

const entry = id => ({ id, sender: "Alice", text: `hi\n${id}` });

it("creates missing storage and round trips one record per line", async t => {
  const directory = join(await temporaryDirectory(t), "history");
  const group = new ChatHistory(directory, "G1", 3);
  const other = new ChatHistory(directory, "G2", 3);
  assert.deepEqual(await group.read(), []);
  const messages = [entry("1"), {
    ...entry("2"), isService: true, reply: "こんにちは"
  }];
  await group.save(messages);
  await other.save([entry("3")]);
  assert.deepEqual(await group.read(), messages);
  assert.deepEqual(await other.read(), [entry("3")]);
  const raw = await readFile(join(directory, "G1.jsonl"), "utf8");
  assert.deepEqual(raw.trimEnd().split("\n").map(JSON.parse), messages);
});

it("checks every retained ID before making room for a new one", async t => {
  const group = new ChatHistory(await temporaryDirectory(t), "G1", 2);
  await group.save([entry("1"), entry("2")]);
  assert.equal(await group.contextForNewMessage("1"), null);
  assert.deepEqual(await group.contextForNewMessage("3"), [entry("2")]);
  await group.save([entry("1"), entry("2"), entry("3")]);
  assert.deepEqual(await group.read(), [entry("2"), entry("3")]);
  assert.deepEqual(await group.contextForNewMessage("1"), [entry("3")]);
});

it("reports damaged lines privately and sees repairs and removal", async t => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "G1.jsonl");
  const group = new ChatHistory(directory, "G1", 1);
  for (const line of [
    "private{", "null", "", '{"id":"private"}',
    `\uFEFF${JSON.stringify(entry("private"))}`,
    JSON.stringify({ ...entry("private"), isService: 1 }),
    JSON.stringify({ ...entry("private"), reply: {} })
  ]) {
    const raw = `${JSON.stringify(entry("1"))}\n${line}\n`;
    await writeFile(path, raw);
    await assert.rejects(group.read(), error => {
      assert.match(error.message, /G1.jsonl.*line 2/);
      assert.doesNotMatch(error.message, /private/);
      return true;
    });
    assert.equal(await readFile(path, "utf8"), raw);
  }
  const invalidUtf8 = Buffer.from(JSON.stringify(entry("private")));
  invalidUtf8[invalidUtf8.indexOf("private")] = 0xff;
  await writeFile(path, invalidUtf8);
  await assert.rejects(group.read(), /G1.jsonl.*line 1/);
  await writeFile(path, JSON.stringify(entry("edited")));
  assert.deepEqual(await group.read(), [entry("edited")]);
  await unlink(path);
  assert.deepEqual(await group.read(), []);
  await mkdir(path);
  await assert.rejects(group.read(), /G1.jsonl/);
});

it("rejects paths and refuses to read through a symlink", async t => {
  const directory = await temporaryDirectory(t);
  for (const id of ["../outside", "/absolute", "a\\b"]) {
    assert.throws(() => new ChatHistory(directory, id, 1));
  }
  await writeFile(join(directory, "other"), JSON.stringify(entry("1")));
  await symlink("other", join(directory, "G1.jsonl"));
  await assert.rejects(new ChatHistory(directory, "G1", 1).read(), /G1.jsonl/);
});

it("cleans up a failed rename without disturbing the destination", async t => {
  const directory = await temporaryDirectory(t);
  const path = join(directory, "G1.jsonl");
  await mkdir(path);
  await writeFile(join(path, "keep"), "old");
  const group = new ChatHistory(directory, "G1", 1);
  await assert.rejects(group.save([entry("2")]), /G1.jsonl/);
  assert.deepEqual(await readdir(directory), ["G1.jsonl"]);
  assert.equal(await readFile(join(path, "keep"), "utf8"), "old");
});
