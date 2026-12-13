import { randomUUID } from "node:crypto";
import {
  constants, mkdir, readFile, rename, rm, writeFile
} from "node:fs/promises";
import { join } from "node:path";

export class ChatHistory {
  constructor(directory, groupId, limit) {
    if (!/^[a-zA-Z0-9_-]+$/.test(groupId)) {
      throw new Error("Invalid history group ID");
    }
    this.directory = directory;
    this.path = join(directory, `${groupId}.jsonl`);
    this.limit = limit;
  }

  async read() {
    let contents;
    try {
      contents = await readFile(this.path, {
        flag: constants.O_RDONLY | constants.O_NOFOLLOW
      });
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw new Error(`Cannot read ${this.path}: ${error.code}`);
    }
    return parseHistory(contents, this.path).slice(-this.limit);
  }

  async contextForNewMessage(id) {
    const history = await this.read();
    // Even the oldest retained message may be the one being redelivered.
    if (history.some(message => message.id === id)) return null;
    return history.length === this.limit ? history.slice(1) : history;
  }

  async save(conversation) {
    const contents = conversation.slice(-this.limit)
      .map(message => JSON.stringify(message) + "\n").join("");
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(temporary, contents, { flag: "wx", mode: 0o600 });
      await rename(temporary, this.path);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw new Error(`Cannot save ${this.path}: ${error.code}`);
    }
  }
}

function parseHistory(contents, path) {
  const messages = [];
  const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
  let start = 0;
  while (start < contents.length) {
    const newline = contents.indexOf("\n", start);
    const end = newline === -1 ? contents.length : newline;
    try {
      const line = decoder.decode(contents.subarray(start, end));
      const message = JSON.parse(line);
      if (!isMessage(message)) throw new Error();
      messages.push(message);
    } catch {
      // JSON parser diagnostics can contain private message text.
      const line = messages.length + 1;
      throw new Error(`Invalid history ${path} at line ${line}`);
    }
    start = end + 1;
  }
  return messages;
}

function isMessage(record) {
  return typeof record?.id === "string" && record.id.length > 0 &&
    typeof record.sender === "string" && typeof record.text === "string" &&
    (record.isService === undefined || typeof record.isService === "boolean") &&
    (record.reply === undefined || typeof record.reply === "string");
}
