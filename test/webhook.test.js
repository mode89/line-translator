import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  acceptWebhook,
  isFromAllowedGroup,
  isSignedByLine,
  isTextMessageWithReplyToken
} from "../src/webhook.js";
import { groupMessage, settings, sign } from "./support/fakes.js";

const SECRET = settings.lineChannelSecret;
const BODY = Buffer.from('{"events":[]}');

describe("isSignedByLine", () => {
  it("accepts a signature made with the channel secret", () => {
    assert.equal(isSignedByLine(BODY, sign(BODY), SECRET), true);
  });

  it("rejects a signature made with another secret", () => {
    const signature = sign(BODY, "other");
    assert.equal(isSignedByLine(BODY, signature, SECRET), false);
  });

  it("rejects a signature of a different body", () => {
    assert.equal(isSignedByLine(BODY, sign("tampered"), SECRET), false);
  });

  it("rejects a missing signature", () => {
    assert.equal(isSignedByLine(BODY, null, SECRET), false);
  });

  it("rejects a signature that is not base64", () => {
    assert.equal(isSignedByLine(BODY, "%%%", SECRET), false);
  });
});

it("submits normalized messages with both cutoffs before returning", () => {
  const event = { ...groupMessage("hi"), timestamp: 1 };
  event.message.mention = { mentionees: [{ isSelf: true }] };
  const body = Buffer.from(JSON.stringify({ events: [event] }));
  const submitted = [];
  const queue = { submit: (...args) => submitted.push(args) };
  assert.equal(acceptWebhook(body, sign(body), settings, queue, 1200), 200);
  assert.deepEqual(submitted, [[{
    type: "messageReceived", groupId: "G1", userId: "U1", messageId: "id-hi",
    text: "hi", isAddressedToBot: true,
    replyToken: "reply-hi", quoteToken: "quote-hi",
    receivedAt: 1200, answerBy: 56200, replyBy: 61200
  }]]);
});

it("queues each text once, addressed only by native self mentions", () => {
  const self = { type: "user", isSelf: true };
  const other = { type: "user", isSelf: false };
  const all = { type: "all" };
  const cases = [
    ["@Bot", undefined, false],
    ["@Bot", [self], true],
    ["@Bot hello", [self], true],
    ["  hi @Bot!\n世界  ", [self], true],
    ["@Bob ask @Bot", [other, self], true],
    ["@All @Bot @Bot", [all, self, self], true],
    ["@Bob", [other], false],
    ["@All", [all], false],
    ["@Bot", [], false],
    ["@Bot", self, false],
    ["@Bot", [null, { isSelf: "true" }, { isSelf: 1 }], false],
    ["@Bot", [null, { isSelf: "true" }, self], true],
    ["reply to @Bot", undefined, false, "bot-message"],
    ["later", undefined, false]
  ];
  const events = cases.map(([text, mentionees, , quotedMessageId], index) => {
    const event = groupMessage(text);
    event.message.id = String(index);
    if (mentionees !== undefined) event.message.mention = { mentionees };
    if (quotedMessageId) event.message.quotedMessageId = quotedMessageId;
    return event;
  });
  const body = Buffer.from(JSON.stringify({ events }));
  const submitted = [];
  const queue = { submit: event => submitted.push(event) };
  assert.equal(acceptWebhook(body, sign(body), settings, queue, 0), 200);
  assert.equal(submitted.length, cases.length);
  for (const [index, [text, , addressed]] of cases.entries()) {
    assert.equal(submitted[index].messageId, String(index));
    assert.equal(submitted[index].text, text);
    assert.equal(submitted[index].isAddressedToBot, addressed, text);
  }
});

describe("event filters", () => {
  const textMessage = groupMessage("hi");

  it("accepts text messages that can be replied to", () => {
    assert.equal(isTextMessageWithReplyToken(textMessage), true);
  });

  it("rejects non-text messages, other events and missing reply tokens", () => {
    for (const change of [
      { message: { type: "sticker" } },
      { type: "follow" },
      { replyToken: undefined }
    ]) {
      const event = { ...textMessage, ...change };
      assert.equal(isTextMessageWithReplyToken(event), false);
    }
  });

  it("requires a group source with a nonempty group ID", () => {
    for (const source of [
      undefined, { type: "user", userId: "U1" }, { type: "room", roomId: "R1" },
      { type: "room", groupId: "G1" }, { type: "group" },
      { type: "group", groupId: "" }, { type: "group", groupId: 1 }
    ]) {
      assert.equal(isFromAllowedGroup({ source }), false);
    }
  });

  it("allows every group when no group is configured", () => {
    assert.equal(isFromAllowedGroup(textMessage), true);
  });

  it("allows only the configured group", () => {
    assert.equal(isFromAllowedGroup(textMessage, "G1"), true);
    assert.equal(isFromAllowedGroup(textMessage, "G2"), false);
  });
});
