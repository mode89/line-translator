import assert from "node:assert/strict";
import { it } from "node:test";
import { update } from "../src/update.js";

const tokens = { replyToken: "reply", quoteToken: "quote" };
const delivery = { groupId: "G1", ...tokens };
const incoming = {
  ...delivery, messageId: "3", text: "hello", userId: "U1", historyLength: 2
};
const first = { id: "1", sender: "Bob", text: "one" };
const second = { id: "2", sender: "Bob", text: "two", reply: "dos" };
const history = [first, second];
const chat = { id: "3", sender: "Alice", text: "hello" };
const service = { ...chat, text: "help", isService: true };
const lookup = { type: "fetchSenderName", groupId: "G1", userId: "U1" };
const done = { state: {}, effect: null };

it("starts with only the group ID in the history request", () => {
  assert.deepEqual(step({}, { type: "messageReceived", ...incoming }), {
    state: incoming, effect: { type: "loadHistory", groupId: "G1" }
  });
});

it("checks every retained ID before making room for a new one", () => {
  for (const messageId of ["1", "2"]) {
    assert.deepEqual(step({ ...incoming, messageId }, {
      type: "historyLoaded", history
    }), done);
  }
  assert.deepEqual(step(incoming, { type: "historyLoaded", history }), {
    state: { ...delivery, messageId: "3", text: "hello", earlier: [second] },
    effect: lookup
  });
});

it("ignores IDs outside the retained window of oversized history", () => {
  const loaded = { type: "historyLoaded", history: [chat, first, second] };
  assert.deepEqual(step({ ...incoming, messageId: "1" }, loaded), done);
  assert.deepEqual(step(incoming, loaded), {
    state: { ...delivery, messageId: "3", text: "hello", earlier: [second] },
    effect: lookup
  });
});

it("checks the latest ID but keeps no context at a limit of one", () => {
  const state = { ...incoming, historyLength: 1 };
  const loaded = { type: "historyLoaded", history };
  assert.deepEqual(step({ ...state, messageId: "2" }, loaded), done);
  assert.deepEqual(step(state, loaded), {
    state: { ...delivery, messageId: "3", text: "hello", earlier: [] },
    effect: lookup
  });
});

for (const [text, message, type] of [
  ["hello", chat, "translateMessage"],
  ["． help", service, "answerServiceMessage"]
]) {
  it(`requests ${type} with the parsed message and context`, () => {
    const state = { ...delivery, messageId: "3", text, earlier: [second] };
    const conversation = [second, message];
    const fetched = { type: "senderNameFetched", sender: "Alice" };
    assert.deepEqual(step(state, fetched), {
      state: { ...delivery, conversation }, effect: { type, conversation }
    });
  });
}

it("sends the candidate but saves only the text LINE accepted", () => {
  const conversation = [second, chat];
  const answer = { type: "answerReceived", text: "hola!" };
  const result = step({ ...delivery, conversation }, answer);
  assert.deepEqual(result, {
    state: { groupId: "G1", conversation },
    effect: { type: "sendReply", ...tokens, text: "hola!" }
  });
  const accepted = { type: "replyAccepted", text: "hola" };
  assert.deepEqual(step(result.state, accepted), {
    state: {},
    effect: {
      type: "saveHistory", groupId: "G1",
      conversation: [second, { ...chat, reply: "hola" }]
    }
  });
});

it("saves ordinary chat without a reply only for deliberate silence", () => {
  const conversation = [second, chat];
  const state = { ...delivery, conversation };
  assert.deepEqual(step(state, { type: "silenceRequested" }), {
    state: {}, effect: { type: "saveHistory", groupId: "G1", conversation }
  });
  assert.deepEqual(step(state, { type: "answerFailed" }), done);
});

it("ends unsuccessful service interactions with a fallback, not a save", () => {
  const state = { ...delivery, conversation: [second, service] };
  for (const type of ["silenceRequested", "answerFailed"]) {
    assert.deepEqual(step(state, { type }), {
      state: {}, effect: { type: "sendFallback", ...tokens }
    });
  }
});

it("never evicts retained records on model or delivery failure", () => {
  const context = step(incoming, { type: "historyLoaded", history });
  const request = step(context.state, {
    type: "senderNameFetched", sender: "Alice"
  });
  assert.deepEqual(step(request.state, { type: "answerFailed" }), done);
  const reply = step(request.state, { type: "answerReceived", text: "hola" });
  assert.deepEqual(step(reply.state, { type: "replyFailed" }), done);
  assert.deepEqual(step({ ...incoming, messageId: "1" }, {
    type: "historyLoaded", history
  }), done);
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
