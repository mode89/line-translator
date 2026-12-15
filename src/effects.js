import { fetchGroupMemberName, replyToLine } from "./line.js";
import { readMetadata, saveMetadata } from "./storage.js";

export async function execute(effect, { token, directory, pi }, log) {
  switch (effect.type) {
    case "loadMetadata": {
      const ids = await readMetadata(directory, effect.groupId);
      return { type: "metadataLoaded", ids };
    }
    case "fetchSenderName": {
      const sender = await fetchGroupMemberName(
        token, effect.groupId, effect.userId, log
      );
      return { type: "senderNameFetched", sender };
    }
    case "askPi": {
      const text = await pi.ask(effect, log);
      if (text === null) return { type: "answerFailed" };
      if (text === "NO_RESPONSE") {
        log?.info("Silence requested");
        return { type: "silenceRequested" };
      }
      log?.info("Answer received");
      return { type: "answerReceived", text };
    }
    case "sendReply": {
      const accepted = await deliver(token, effect, log);
      if (accepted !== null) log?.info("Reply accepted");
      return { type: accepted === null ? "replyFailed" : "replyAccepted" };
    }
    case "sendFallback": {
      const accepted = await deliver(token, effect, log);
      if (accepted !== null) log?.info("Fallback delivered");
      return null;
    }
    case "saveMetadata":
      await saveMetadata(directory, effect.groupId, effect.ids);
      return null;
    default:
      throw new Error(`Unknown effect type: ${effect.type}`);
  }
}

function deliver(token, { replyToken, text, quoteToken, deadline }, log) {
  if (Date.now() >= deadline) {
    log?.error("Message expired", "before delivery");
    return null;
  }
  return replyToLine(token, replyToken, text, quoteToken, log);
}
