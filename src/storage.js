import { randomUUID } from "node:crypto";
import {
  constants, lstat, mkdir, readFile, rename, rm, writeFile
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { recentIds } from "./processed-messages.js";

// These diagnostics can be logged without exposing session paths or data.
export class StorageError extends Error {}

export async function prepareWorkDirectory(directory) {
  const work = resolve(directory, "work");
  await ensurePrivateDirectory(work);
  return work;
}

export async function prepareSessionPath(directory, groupId) {
  const group = await prepareGroupDirectory(directory, groupId);
  return join(group, "session.jsonl");
}

async function prepareGroupDirectory(directory, groupId) {
  if (typeof groupId !== "string" || !/^[a-zA-Z0-9_-]+$/.test(groupId)) {
    throw new StorageError("Invalid group ID");
  }
  const group = resolve(directory, "sessions", groupId);
  await ensurePrivateDirectory(group);
  return group;
}

async function ensurePrivateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path);
  if (!info.isDirectory() || (info.mode & 0o077)) {
    throw new StorageError("Expected a private directory");
  }
}

async function metadataPath(directory, groupId) {
  const group = await prepareGroupDirectory(directory, groupId);
  return join(group, "meta.jsonl");
}

export async function readMetadata(directory, groupId) {
  const path = await metadataPath(directory, groupId);
  let contents;
  try {
    contents = await readFile(path, {
      flag: constants.O_RDONLY | constants.O_NOFOLLOW
    });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new StorageError(`Cannot read meta.jsonl: ${error.code}`);
  }
  return parseMetadata(contents);
}

export async function saveMetadata(directory, groupId, ids) {
  const path = await metadataPath(directory, groupId);
  const contents = recentIds(ids)
    .map(messageId => JSON.stringify({ messageId }) + "\n").join("");
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw new StorageError(`Cannot save meta.jsonl: ${error.code}`);
  }
}

function parseMetadata(contents) {
  const ids = [];
  const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
  let start = 0;
  while (start < contents.length) {
    const newline = contents.indexOf("\n", start);
    const end = newline === -1 ? contents.length : newline;
    try {
      const record = JSON.parse(decoder.decode(contents.subarray(start, end)));
      if (typeof record?.messageId !== "string" || !record.messageId ||
          Object.keys(record).length !== 1) throw new Error();
      ids.push(record.messageId);
    } catch {
      // JSON parser diagnostics can contain private data.
      throw new StorageError(`Invalid meta.jsonl at line ${ids.length + 1}`);
    }
    start = end + 1;
  }
  return recentIds(ids);
}
