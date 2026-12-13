import { execute } from "./effects.js";
import { update } from "./update.js";

export async function handleMessage(lineEvent, config, historyDir) {
  let state = {};
  let event = messageReceived(lineEvent, config.historyLength);
  while (event !== null) {
    const next = update(state, event);
    state = next.state;
    if (next.effect === null) return;
    event = await execute(next.effect, config, historyDir);
  }
}

function messageReceived({ source, message, replyToken }, historyLength) {
  return {
    type: "messageReceived",
    groupId: source.groupId,
    userId: source.userId,
    messageId: message.id,
    text: message.text,
    replyToken,
    quoteToken: message.quoteToken,
    historyLength
  };
}
