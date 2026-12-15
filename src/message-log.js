export function logReceipt(event, receivedAt) {
  const { message, deliveryContext, timestamp } = event;
  const messageId = logId(message.id);
  if (deliveryContext?.isRedelivery !== true) {
    console.log(`Message received: id=${messageId}`);
    return;
  }
  const delay = Number.isFinite(timestamp)
    ? ` delay=${receivedAt - timestamp}ms` : "";
  console.log(`Message redelivered: id=${messageId}${delay}`);
}

export function messageLog({ messageId, receivedAt }) {
  const id = logId(messageId);
  function context() {
    return `id=${id} elapsed=${Date.now() - receivedAt}ms`;
  }
  return {
    info(label) {
      console.log(`${label}: ${context()}`);
    },
    error(label, detail) {
      const key = typeof detail === "number" ? "status" : "reason";
      console.error(`${label}: ${context()} ${key}=${detail}`);
    }
  };
}

function logId(id) {
  return /\s/.test(id) ? JSON.stringify(id) : id;
}
