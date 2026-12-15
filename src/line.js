const LINE_MAX_TEXT_LENGTH = 5000;
const UNKNOWN_SENDER = "Unknown";
const LINE_TIMEOUT_MS = 5000;

export async function fetchGroupMemberName(
  accessToken, groupId, userId, log = console
) {
  if (!userId) return UNKNOWN_SENDER;

  try {
    const response = await fetch(
      `https://api.line.me/v2/bot/group/${groupId}/member/${userId}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(LINE_TIMEOUT_MS)
      }
    );
    if (!response.ok) {
      log.error("LINE member lookup failed", response.status);
      response.body?.cancel().catch(() => {});
      return UNKNOWN_SENDER;
    }
    const { displayName } = await response.json();
    return typeof displayName === "string" ? displayName : UNKNOWN_SENDER;
  } catch (error) {
    log.error("LINE member lookup failed", error.name);
    return UNKNOWN_SENDER;
  }
}

// Resolves to the exact text accepted by LINE, or null on failure.
export async function replyToLine(
  accessToken, replyToken, text, quoteToken, log = console
) {
  const reply = truncateForLine(text);
  try {
    const response = await fetch(
      "https://api.line.me/v2/bot/message/reply",
      {
        method: "POST",
        signal: AbortSignal.timeout(LINE_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          replyToken,
          messages: [{ type: "text", text: reply, quoteToken }]
        })
      }
    );
    // Delivery is decided by the status, not cleanup of the unused body.
    response.body?.cancel().catch(() => {});
    if (response.ok) return reply;
    log.error("LINE reply failed", response.status);
  } catch (error) {
    log.error("LINE reply failed", error.name);
  }
  return null;
}

export function truncateForLine(text) {
  if (text.length <= LINE_MAX_TEXT_LENGTH) {
    return text;
  }

  const cut = text.slice(0, LINE_MAX_TEXT_LENGTH);
  const lastCode = cut.charCodeAt(cut.length - 1);

  // Drop a dangling high surrogate so an emoji is not split in half.
  return lastCode >= 0xd800 && lastCode <= 0xdbff ? cut.slice(0, -1) : cut;
}
