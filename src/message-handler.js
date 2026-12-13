import { ChatHistory } from "./chat-history.js";
import { SILENCE } from "./chat-prompt.js";
import { fetchGroupMemberName, replyToLine } from "./line.js";
import {
  SERVICE_FAILURE_TEXT,
  answerServiceMessage,
  parseMessageText
} from "./service-message.js";
import { translateLatestMessage } from "./translation.js";

export async function handleMessage(event, config, historyDir) {
  const { groupId, userId } = event.source;
  const { id, text, quoteToken } = event.message;
  const history = new ChatHistory(historyDir, groupId, config.historyLength);
  const earlier = await history.contextForNewMessage(id);
  if (earlier === null) return;

  const token = config.lineChannelAccessToken;
  const sender = await fetchGroupMemberName(token, groupId, userId);
  const message = { id, sender, ...parseMessageText(text) };
  const conversation = [...earlier, message];
  const respond = message.isService
    ? answerServiceMessage : translateLatestMessage;
  const answer = await respond(conversation, {
    apiKey: config.openRouterApiKey,
    modelSetting: config.openRouterModel
  });

  if (answer === SILENCE && !message.isService) {
    return history.save(conversation);
  }

  const deliver = reply =>
    replyToLine(token, event.replyToken, reply, quoteToken);
  if (answer === null || answer === SILENCE) {
    if (message.isService) await deliver(SERVICE_FAILURE_TEXT);
    return;
  }

  const reply = await deliver(answer);
  if (reply !== null) await history.save([...earlier, { ...message, reply }]);
}
