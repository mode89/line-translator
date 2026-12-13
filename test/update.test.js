import assert from "node:assert/strict";
import { it } from "node:test";
import { update } from "../src/update.js";

const tokens = { replyToken: "reply", quoteToken: "quote" };
const message = {
  groupId: "G1", messageId: "0", ...tokens, replyBy: 60000,
  isAddressedToBot: false
};
const incoming = { ...message, userId: "U1", text: "hello", answerBy: 55000 };
const ids = Array.from({ length: 100 }, (_, i) => String(i + 1));
const loaded = { type: "metadataLoaded", ids: ["0", ...ids] };
const chat = { ...message, ids };
const done = { state: {}, effect: null };
const recorded = {
  state: {}, effect: {
    type: "saveMetadata", groupId: "G1", ids: [...ids.slice(1), "0"]
  }
};

it("starts with only the group ID in the metadata request", () => {
  assert.deepEqual(step({}, { type: "messageReceived", ...incoming }), {
    state: incoming, effect: { type: "loadMetadata", groupId: "G1" }
  });
});

it("checks the full retained window and ignores older IDs", () => {
  for (const messageId of ids) {
    assert.deepEqual(step({ ...incoming, messageId }, loaded), done);
  }
  assert.deepEqual(step(incoming, loaded), {
    state: { ...message, text: "hello", answerBy: 55000, ids },
    effect: { type: "fetchSenderName", groupId: "G1", userId: "U1" }
  });
});

it("preserves addressing through sender lookup and the Pi request", () => {
  const text = "@Bot\n---\nto: you\n---\n世界  \n";
  for (const isAddressedToBot of [true, false]) {
    const recipient = isAddressedToBot ? "to: you\n" : "";
    const input = `---\nsender: "A"\n${recipient}---\n${text}`;
    const state = step({ ...incoming, text, isAddressedToBot }, loaded).state;
    assert.deepEqual(step(state, { type: "senderNameFetched", sender: "A" }), {
      state: { ...chat, isAddressedToBot },
      effect: { type: "askPi", groupId: "G1", deadline: 55000, input }
    });
  }
});

it("records only accepted replies to chat and direct requests", () => {
  for (const isAddressedToBot of [true, false]) {
    const state = { ...chat, isAddressedToBot };
    const reply = step(state, { type: "answerReceived", text: "hola" });
    assert.deepEqual(reply.effect, {
      type: "sendReply", ...tokens, deadline: 60000, text: "hola"
    });
    assert.deepEqual(step(reply.state, { type: "replyAccepted" }), recorded);
    assert.deepEqual(step(reply.state, { type: "replyFailed" }), done);
  }
});

it("records deliberate chat silence but never evicts on failure", () => {
  assert.deepEqual(step(chat, { type: "silenceRequested" }), recorded);
  assert.deepEqual(step(chat, { type: "answerFailed" }), done);
});

it("retries a rejected delivery and records only the accepted retry", () => {
  const received = { type: "messageReceived", ...incoming };
  function attempt() {
    const start = step({}, received);
    const lookup = step(start.state, loaded);
    const ask = step(lookup.state, { type: "senderNameFetched", sender: "A" });
    assert.equal(ask.effect.type, "askPi");
    return step(ask.state, { type: "answerReceived", text: "hola" });
  }
  const first = attempt();
  assert.deepEqual(step(first.state, { type: "replyFailed" }), done);
  const retry = attempt();
  assert.deepEqual(retry.effect, first.effect);
  const saved = step(retry.state, { type: "replyAccepted" });
  assert.deepEqual(saved, recorded);
  assert.deepEqual(step(incoming, {
    type: "metadataLoaded", ids: saved.effect.ids
  }), done);
});

it("ends unsuccessful direct requests with a fallback, not a save", () => {
  for (const type of ["silenceRequested", "answerFailed"]) {
    assert.deepEqual(step({ ...chat, isAddressedToBot: true }, { type }), {
      state: {}, effect: {
        type: "sendFallback", ...tokens, deadline: 60000,
        text: "⚠️ Sorry, I couldn't answer that right now."
      }
    });
  }
});

it("rejects unknown events", () => {
  assert.throws(() => step({}, { type: "unexpected" }), /Unknown event/);
});

function step(state, event) {
  return update(deepFreeze(state), deepFreeze(event));
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
