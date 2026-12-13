import assert from "node:assert/strict";
import {
  mkdir, open, readFile, readdir, stat, symlink, unlink, writeFile
} from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
  prepareSessionPath, readMetadata, saveMetadata
} from "../src/storage.js";
import { temporaryDirectory } from "./support/fakes.js";

const record = messageId => JSON.stringify({ messageId });

async function storage(t) {
  const directory = await temporaryDirectory(t);
  assert.deepEqual(await readMetadata(directory, "G1"), []);
  const group = join(directory, "sessions/G1");
  return { directory, group, path: join(group, "meta.jsonl") };
}

it("keeps only 100 IDs per private group and one record per line", async t => {
  const { directory, group, path } = await storage(t);
  const ids = Array.from({ length: 110 }, (_, i) => String(i));
  await saveMetadata(directory, "G1", ids);
  assert.deepEqual(await readMetadata(directory, "G2"), []);
  await saveMetadata(directory, "G2", ["another"]);
  assert.deepEqual(await readMetadata(directory, "G1"), ids.slice(10));
  assert.equal(await readFile(path, "utf8"),
    ids.slice(10).map(record).join("\n") + "\n");
  assert.equal((await stat(group)).mode & 0o777, 0o700);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

it("prepares a private group without creating or changing files", async t => {
  const directory = await temporaryDirectory(t);
  const session = await prepareSessionPath(directory, "G1");
  const group = join(directory, "sessions/G1");
  assert.equal(session, join(group, "session.jsonl"));
  assert.equal((await stat(group)).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(group), []);
  await writeFile(session, "Pi owns this");
  await prepareSessionPath(directory, "G1");
  assert.equal(await readFile(session, "utf8"), "Pi owns this");
});

it("atomically replaces only metadata, not Pi's session", async t => {
  const { directory, group, path } = await storage(t);
  const session = join(group, "session.jsonl");
  await writeFile(session, "Pi owns this");
  await saveMetadata(directory, "G1", ["old"]);
  await using previous = await open(path);
  await saveMetadata(directory, "G1", ["new"]);
  assert.equal(await previous.readFile("utf8"), record("old") + "\n");
  assert.deepEqual(await readMetadata(directory, "G1"), ["new"]);
  assert.deepEqual(await readdir(group), ["meta.jsonl", "session.jsonl"]);
  assert.equal(await readFile(session, "utf8"), "Pi owns this");
});

it("reports damaged lines privately and sees repairs and removal", async t => {
  const { directory, path } = await storage(t);
  for (const line of [
    "private{", "null", "", '{"id":"private"}', record(""), record(2),
    `\uFEFF${record("private")}`, '{"messageId":"private","extra":1}'
  ]) {
    const raw = `${record("1")}\n${line}\n`;
    await writeFile(path, raw);
    await assert.rejects(readMetadata(directory, "G1"), error => {
      assert.match(error.message, /meta.jsonl.*line 2/);
      assert.doesNotMatch(error.message, /private/);
      return true;
    });
    assert.equal(await readFile(path, "utf8"), raw);
  }
  const invalidUtf8 = Buffer.from(record("private"));
  invalidUtf8[invalidUtf8.indexOf("private")] = 0xff;
  await writeFile(path, invalidUtf8);
  await assert.rejects(readMetadata(directory, "G1"), /meta.jsonl.*line 1/);
  await writeFile(path, record("edited"));
  assert.deepEqual(await readMetadata(directory, "G1"), ["edited"]);
  await unlink(path);
  assert.deepEqual(await readMetadata(directory, "G1"), []);
  await mkdir(path);
  await assert.rejects(readMetadata(directory, "G1"), /meta.jsonl/);
});

it("rejects paths and refuses to read through a symlink", async t => {
  const { directory, path } = await storage(t);
  for (const id of ["../outside", "/absolute", "a\\b", "", undefined]) {
    await assert.rejects(prepareSessionPath(directory, id), /Invalid group ID/);
    await assert.rejects(readMetadata(directory, id), /Invalid group ID/);
    await assert.rejects(saveMetadata(directory, id, []), /Invalid group ID/);
  }
  await writeFile(join(directory, "other"), record("1"));
  await symlink("G1", join(directory, "sessions/G2"));
  await assert.rejects(readMetadata(directory, "G2"), /private directory/);
  await symlink(join(directory, "other"), path);
  await assert.rejects(readMetadata(directory, "G1"), /meta.jsonl/);
});

it("cleans up a failed rename without disturbing the destination", async t => {
  const { directory, group, path } = await storage(t);
  await mkdir(path);
  await writeFile(join(path, "keep"), "old");
  await assert.rejects(saveMetadata(directory, "G1", ["2"]), /meta.jsonl/);
  assert.deepEqual(await readdir(group), ["meta.jsonl"]);
  assert.equal(await readFile(join(path, "keep"), "utf8"), "old");
});
