export const SERVICE_FAILURE_TEXT =
  "⚠️ Sorry, I couldn't answer that right now.";

const DOTS = ".．。";
// Zero-width characters look blank but \s does not match them.
const BLANK = String.raw`\s\u200B-\u200D\u2060`;
// One dot, then text; two dots in a row, as in "...", start ordinary chat.
const SERVICE_PREFIX = new RegExp(
  `^[${DOTS}](?![${DOTS}])[${BLANK}]*(?=[^${BLANK}])`,
  "u"
);

export function parseMessageText(text) {
  const prefix = text.match(SERVICE_PREFIX);
  return prefix
    ? { text: text.slice(prefix[0].length), isService: true }
    : { text };
}

export function formatMessage(sender, { text, isService }) {
  const service = isService ? "service: true\n" : "";
  return `---\nsender: ${JSON.stringify(sender)}\n${service}---\n${text}`;
}
