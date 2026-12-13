import { fetchGroupMemberName, replyToLine } from "./line.js";
import { readMetadata, saveMetadata } from "./storage.js";

export async function execute(effect, { token, directory, pi }) {
  switch (effect.type) {
    case "loadMetadata": {
      const ids = await readMetadata(directory, effect.groupId);
      return { type: "metadataLoaded", ids };
    }
    case "fetchSenderName": {
      const sender = await fetchGroupMemberName(
        token, effect.groupId, effect.userId
      );
      return { type: "senderNameFetched", sender };
    }
    case "askPi": {
      const text = await pi.ask(effect);
      if (text === "NO_RESPONSE") return { type: "silenceRequested" };
      if (text === null) return { type: "answerFailed" };
      return { type: "answerReceived", text };
    }
    case "sendReply": {
      const accepted = await deliver(token, effect);
      return { type: accepted === null ? "replyFailed" : "replyAccepted" };
    }
    case "sendFallback":
      await deliver(token, effect);
      return null;
    case "saveMetadata":
      await saveMetadata(directory, effect.groupId, effect.ids);
      return null;
    default:
      throw new Error(`Unknown effect type: ${effect.type}`);
  }
}

function deliver(token, { replyToken, text, quoteToken, deadline }) {
  if (Date.now() >= deadline) return null;
  return replyToLine(token, replyToken, text, quoteToken);
}
