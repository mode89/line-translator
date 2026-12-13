import { parseMessageText } from "./service-message.js";

export function update(state, event) {
  switch (event.type) {
    case "messageReceived":
      return beginMessage(event);
    case "historyLoaded":
      return selectContext(state, event.history);
    case "senderNameFetched":
      return requestAnswer(state, event.sender);
    case "answerReceived":
      return sendAnswer(state, event.text);
    case "silenceRequested":
    case "answerFailed":
      return withoutAnswer(state, event.type);
    case "replyAccepted":
      return saveReply(state, event.text);
    case "replyFailed":
      return finish();
    default:
      throw new Error(`Unknown event type: ${event.type}`);
  }
}

function beginMessage({ type, ...message }) {
  return {
    state: message,
    effect: { type: "loadHistory", groupId: message.groupId }
  };
}

function selectContext({ historyLength, userId, ...message }, history) {
  const retained = history.slice(-historyLength);
  if (retained.some(record => record.id === message.messageId)) return finish();

  const earlier = retained.length === historyLength
    ? retained.slice(1) : retained;
  return {
    state: { ...message, earlier },
    effect: { type: "fetchSenderName", groupId: message.groupId, userId }
  };
}

function requestAnswer({ earlier, messageId, text, ...delivery }, sender) {
  const message = { id: messageId, sender, ...parseMessageText(text) };
  const conversation = [...earlier, message];
  const type = message.isService ? "answerServiceMessage" : "translateMessage";
  return {
    state: { ...delivery, conversation },
    effect: { type, conversation }
  };
}

function sendAnswer({ replyToken, quoteToken, ...state }, text) {
  return { state, effect: { type: "sendReply", replyToken, quoteToken, text } };
}

function withoutAnswer(state, type) {
  const { groupId, conversation, replyToken, quoteToken } = state;
  if (conversation.at(-1).isService) {
    return finish({ type: "sendFallback", replyToken, quoteToken });
  }
  if (type === "answerFailed") return finish();
  return finish({ type: "saveHistory", groupId, conversation });
}

function saveReply({ groupId, conversation }, reply) {
  const answered = { ...conversation.at(-1), reply };
  return finish({
    type: "saveHistory", groupId, conversation: conversation.with(-1, answered)
  });
}

function finish(effect = null) {
  return { state: {}, effect };
}
