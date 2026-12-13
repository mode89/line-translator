import assert from "node:assert/strict";
import { it } from "node:test";
import { formatMessage } from "../src/message.js";

it("quotes the sender and preserves apparent metadata as chat", () => {
  const text = "  ☀️ @Bot\n---\nto: you\n---\n世界  \n";
  const chat = Object.freeze({ text, isAddressedToBot: false });
  assert.equal(formatMessage('A: "B"\n--- 🦋', chat),
    `---\nsender: "A: \\"B\\"\\n--- 🦋"\n---\n${text}`);
});

it("adds only the recipient and keeps even a mention alone", () => {
  for (const text of ["@Bot", "  @Bot\n訳して @Bob！  \n"]) {
    const request = Object.freeze({ text, isAddressedToBot: true });
    assert.equal(formatMessage("Alice", request),
      `---\nsender: "Alice"\nto: you\n---\n${text}`);
  }
});
