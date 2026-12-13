import { writeFileSync, writeSync } from "node:fs";
import {
  fauxProvider, fauxAssistantMessage, getCurrentSystemPrompt, getCurrentTools
} from "@earendil-works/pi-ai";

export default function (pi) {
  const fake = fauxProvider();
  fake.setResponses([async ({ messages }, options, state, model) => {
    const turns = messages.filter(m => ["user", "assistant"].includes(m.role))
      .map(({ content }) => typeof content === "string" ? content :
        content.filter(c => c.type === "text").map(c => c.text).join(""));
    writeFileSync(process.env.TRACE, JSON.stringify({
      turns, model: `${model.provider}/${model.id}`,
      prompt: getCurrentSystemPrompt(messages), tools: getCurrentTools(messages)
    }), { mode: 0o600 });
    const response = JSON.parse(process.env.FAUX_RESPONSE);
    switch (response.scenario) {
      case "empty": return fauxAssistantMessage([]);
      case "partial":
        // Simulate a CLI that wrote text before reporting a failed turn.
        writeSync(1, "private partial");
        // fall through
      case "error": return {
        ...fauxAssistantMessage([]), stopReason: "error",
        errorMessage: "private provider diagnostic"
      };
      case "stall": return new Promise(() => setInterval(() => {}, 1000));
      default: return fauxAssistantMessage(response.text);
    }
  }]);
  pi.registerProvider(fake.provider);
}
