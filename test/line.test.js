import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  fetchGroupMemberName,
  replyToLine,
  truncateForLine
} from "../src/line.js";
import {
  responseWithBrokenBody, silenceConsoleError, stubFetch
} from "./support/fakes.js";

describe("fetchGroupMemberName", () => {
  it("returns the member's display name in the group", async t => {
    const calls = stubFetch(t, () => Response.json({ displayName: "Alice" }));

    assert.equal(await fetchGroupMemberName("token", "G1", "U1"), "Alice");
    assert.equal(calls[0].url, "https://api.line.me/v2/bot/group/G1/member/U1");
    assert.equal(calls[0].init.headers.Authorization, "Bearer token");
  });

  it("returns Unknown without asking LINE if there is no user id", async t => {
    const calls = stubFetch(t, () => assert.fail("LINE should not be called"));

    const name = await fetchGroupMemberName("token", "G1", undefined);
    assert.equal(name, "Unknown");
    assert.equal(calls.length, 0);
  });

  it("logs only the LINE status if body cleanup also fails", async t => {
    stubFetch(t, () => responseWithBrokenBody(404));
    const logged = silenceConsoleError(t);

    assert.equal(await fetchGroupMemberName("token", "G1", "U1"), "Unknown");
    assert.equal(logged.mock.callCount(), 1);
    assert.equal(logged.mock.calls[0].arguments.at(-1), 404);
  });

  it("returns Unknown and logs when the request fails", async t => {
    stubFetch(t, () => {
      throw new Error("network down");
    });
    const logged = silenceConsoleError(t);

    assert.equal(await fetchGroupMemberName("token", "G1", "U1"), "Unknown");
    assert.equal(logged.mock.callCount(), 1);
  });
});

describe("replyToLine", () => {
  it("replies with the text, quoting the original message", async t => {
    const calls = stubFetch(t, () => new Response(""));

    const acceptedText = await replyToLine(
      "token",
      "reply-token",
      "Hello",
      "quote-token"
    );

    assert.equal(acceptedText, "Hello");
    assert.equal(calls[0].url, "https://api.line.me/v2/bot/message/reply");
    assert.equal(calls[0].init.headers.Authorization, "Bearer token");
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      replyToken: "reply-token",
      messages: [{ type: "text", text: "Hello", quoteToken: "quote-token" }]
    });
  });

  it("reports failure and logs when LINE answers with an error", async t => {
    stubFetch(t, () => new Response("invalid reply token", { status: 400 }));
    const logged = silenceConsoleError(t);

    assert.equal(await replyToLine("token", "reply-token", "Hello"), null);
    assert.equal(logged.mock.callCount(), 1);
  });

  it("reports failure and logs when the request fails", async t => {
    stubFetch(t, () => {
      throw new Error("network down");
    });
    const logged = silenceConsoleError(t);

    assert.equal(await replyToLine("token", "reply-token", "Hello"), null);
    assert.equal(logged.mock.callCount(), 1);
  });
});

describe("truncateForLine", () => {
  it("keeps text within LINE's 5000-character limit unchanged", () => {
    const text = "a".repeat(5000);
    assert.equal(truncateForLine(text), text);
  });

  it("cuts longer text to 5000 characters", () => {
    assert.equal(truncateForLine("a".repeat(6000)), "a".repeat(5000));
  });

  it("drops an emoji that would be split at the limit", () => {
    assert.equal(truncateForLine("a".repeat(4999) + "😀"), "a".repeat(4999));
  });
});
