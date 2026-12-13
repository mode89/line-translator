export const FALLBACK_TEXT = "⚠️ Sorry, I couldn't answer that right now.";

export function formatMessage(sender, { text, isAddressedToBot }) {
  const recipient = isAddressedToBot ? "to: you\n" : "";
  return `---\nsender: ${JSON.stringify(sender)}\n${recipient}---\n${text}`;
}
