import { execute } from "./effects.js";
import { messageLog } from "./message-log.js";
import { update } from "./update.js";

export async function handleMessage(event, runtime) {
  const log = messageLog(event);
  if (Date.now() >= event.answerBy) {
    log.error("Message expired", "before processing");
    return;
  }
  let state = {};
  while (event !== null) {
    const next = update(state, event);
    state = next.state;
    if (next.effect === null) {
      if (event.type === "metadataLoaded") log.info("Duplicate ignored");
      return;
    }
    event = await execute(next.effect, runtime, log);
  }
}
