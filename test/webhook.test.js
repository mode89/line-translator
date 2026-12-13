import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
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
