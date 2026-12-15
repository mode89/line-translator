import { createHmac, timingSafeEqual } from "node:crypto";
import { logReceipt } from "./message-log.js";

export function acceptWebhook(body, signature, config, queue, receivedAt) {
  if (!isSignedByLine(body, signature, config.lineChannelSecret)) return 401;
  let payload;
  try {
    payload = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(body));
  } catch {
    return 400;
  }
  if (!Array.isArray(payload?.events)) return 400;
  for (const event of payload.events) {
    if (isTextMessageWithReplyToken(event) &&
        isFromAllowedGroup(event, config.allowedGroupId)) {
      logReceipt(event, receivedAt);
      queue.submit(messageReceived(event, receivedAt));
    }
  }
  return 200;
}

export function messageReceived({ source, message, replyToken }, receivedAt) {
  const mentionees = message.mention?.mentionees;
  return {
    type: "messageReceived",
    receivedAt,
    groupId: source.groupId,
    userId: source.userId,
    messageId: message.id,
    text: message.text,
    isAddressedToBot: Array.isArray(mentionees) &&
      mentionees.some(entry => entry?.isSelf === true),
    replyToken,
    quoteToken: message.quoteToken,
    answerBy: receivedAt + 55_000,
    replyBy: receivedAt + 60_000
  };
}

export function isSignedByLine(body, signature, secret) {
  if (!signature) return false;
  const expected = createHmac("sha256", secret).update(body).digest("base64");
  const received = Buffer.from(signature);
  return received.length === expected.length &&
    timingSafeEqual(received, Buffer.from(expected));
}

export function isTextMessageWithReplyToken(event) {
  return event?.type === "message" && event.message?.type === "text" &&
    typeof event.message.text === "string" &&
    typeof event.message.id === "string" && event.message.id.length > 0 &&
    typeof event.replyToken === "string" && event.replyToken.length > 0;
}

export function isFromAllowedGroup(event, allowedGroupId) {
  const source = event?.source;
  return source?.type === "group" &&
    typeof source.groupId === "string" && source.groupId.length > 0 &&
    (allowedGroupId === undefined || source.groupId === allowedGroupId);
}
