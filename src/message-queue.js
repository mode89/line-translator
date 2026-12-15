import { messageLog } from "./message-log.js";
import { StorageError } from "./storage.js";

export function createQueue(handleMessage) {
  const lastJobByGroup = new Map();
  return {
    submit(event) {
      const { groupId } = event;
      const previous = lastJobByGroup.get(groupId) ?? Promise.resolve();
      const job = previous.then(() => handleMessage(event))
        .catch(error => {
          const reason = error instanceof StorageError
            ? error.message : error?.code ?? error?.name ?? "unknown";
          messageLog(event).error("Message processing failed", reason);
        })
        .finally(() => {
          if (lastJobByGroup.get(groupId) === job) {
            lastJobByGroup.delete(groupId);
          }
        });
      lastJobByGroup.set(groupId, job);
    },
    drain() {
      return Promise.all(lastJobByGroup.values());
    }
  };
}
