import { recentIds } from "./processed-messages.js";
import {
  formatMessage, parseMessageText, SERVICE_FAILURE_TEXT
} from "./service-message.js";

export function update(state, event) {
  switch (event.type) {
    case "messageReceived":
      return beginMessage(event);
    case "metadataLoaded":
      return checkDuplicate(state, event.ids);
    case "senderNameFetched":
      return requestAnswer(state, event.sender);
    case "answerReceived":
      return {
        state,
        effect: { type: "sendReply", ...delivery(state), text: event.text }
      };
    case "silenceRequested":
    case "answerFailed":
      if (state.isService) {
        return finish({
          type: "sendFallback", ...delivery(state), text: SERVICE_FAILURE_TEXT
        });
      }
      return event.type === "silenceRequested" ? recordId(state) : finish();
    case "replyAccepted":
      return recordId(state);
    case "replyFailed":
      return finish();
    default:
      throw new Error(`Unknown event type: ${event.type}`);
  }
}

function beginMessage({ type, ...message }) {
  return {
    state: message,
    effect: { type: "loadMetadata", groupId: message.groupId }
  };
}

function checkDuplicate({ userId, ...message }, ids) {
  const retained = recentIds(ids);
  if (retained.includes(message.messageId)) return finish();
  return {
    state: { ...message, ids: retained },
    effect: { type: "fetchSenderName", groupId: message.groupId, userId }
  };
}

function requestAnswer({ text, answerBy, ...state }, sender) {
  const message = parseMessageText(text);
  return {
    state: { ...state, isService: message.isService === true },
    effect: {
      type: "askPi", groupId: state.groupId, deadline: answerBy,
      input: formatMessage(sender, message)
    }
  };
}

function delivery({ replyToken, quoteToken, replyBy }) {
  return { replyToken, quoteToken, deadline: replyBy };
}

function recordId({ groupId, messageId, ids }) {
  return finish({
    type: "saveMetadata", groupId, ids: recentIds([...ids, messageId])
  });
}

function finish(effect = null) {
  return { state: {}, effect };
}
