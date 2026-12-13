export function createQueue(handleMessage) {
  const lastJobByGroup = new Map();
  return {
    submit(event) {
      const { groupId } = event.source;
      const previous = lastJobByGroup.get(groupId) ?? Promise.resolve();
      const job = previous.then(() => handleMessage(event))
        .catch(error => {
          console.error("Message processing failed:", error.message);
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
