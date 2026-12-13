import { readHistory, saveHistory } from "./chat-history.js";
import { SILENCE } from "./chat-prompt.js";
import { fetchGroupMemberName, replyToLine } from "./line.js";
import {
  SERVICE_FAILURE_TEXT, answerServiceMessage
} from "./service-message.js";
import { translateLatestMessage } from "./translation.js";

export async function execute(effect, config, historyDir) {
  const token = config.lineChannelAccessToken;
  switch (effect.type) {
    case "loadHistory": {
      const history = await readHistory(historyDir, effect.groupId);
      return { type: "historyLoaded", history };
    }
    case "fetchSenderName": {
      const sender = await fetchGroupMemberName(
        token, effect.groupId, effect.userId
      );
      return { type: "senderNameFetched", sender };
    }
    case "translateMessage":
    case "answerServiceMessage": {
      const respond = effect.type === "translateMessage"
        ? translateLatestMessage : answerServiceMessage;
      const text = await respond(effect.conversation, {
        apiKey: config.openRouterApiKey,
        modelSetting: config.openRouterModel
      });
      if (text === SILENCE) return { type: "silenceRequested" };
      if (text === null) return { type: "answerFailed" };
      return { type: "answerReceived", text };
    }
    case "sendReply": {
      const text = await replyToLine(
        token, effect.replyToken, effect.text, effect.quoteToken
      );
      return text === null ? { type: "replyFailed" }
        : { type: "replyAccepted", text };
    }
    case "sendFallback":
      await replyToLine(
        token, effect.replyToken, SERVICE_FAILURE_TEXT, effect.quoteToken
      );
      return null;
    case "saveHistory":
      await saveHistory(historyDir, effect.groupId, effect.conversation);
      return null;
    default:
      throw new Error(`Unknown effect type: ${effect.type}`);
  }
}
