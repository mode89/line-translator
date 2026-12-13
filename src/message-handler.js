import { execute } from "./effects.js";
import { update } from "./update.js";

export async function handleMessage(event, runtime) {
  if (Date.now() >= event.answerBy) {
    console.error("Message expired before processing");
    return;
  }
  let state = {};
  while (event !== null) {
    const next = update(state, event);
    state = next.state;
    if (next.effect === null) return;
    event = await execute(next.effect, runtime);
  }
}
