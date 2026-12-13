const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_TIMEOUT_MS = 30_000;
const REASONING_EFFORTS = ["xhigh", "high", "medium", "low", "minimal", "none"];

// Resolves to the model's trimmed answer, or null when the answer is empty or
// the request fails.
export async function askModel(messages, { apiKey, modelSetting }) {
  try {
    const response = await fetch(OPENROUTER_URL, {
      method: "POST",
      signal: AbortSignal.timeout(OPENROUTER_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ ...parseModelSetting(modelSetting), messages })
    });

    if (!response.ok) {
      console.error("OpenRouter request failed:", response.status);
      response.body?.cancel().catch(() => {});
      return null;
    }

    const { error, choices } = await response.json();
    const choice = choices?.[0];
    if (error || choice?.error || choice?.finish_reason === "error") {
      console.error("OpenRouter reported a failed completion");
      return null;
    }
    const answer = choice?.message?.content?.trim();
    if (!answer) console.error("OpenRouter returned no usable answer");
    return answer || null;
  } catch (error) {
    console.error("OpenRouter request failed:", error.name);
    return null;
  }
}

// OpenRouter model ids may already carry ":" variants (e.g. ":free"), so only
// a known effort suffix is split off.
export function parseModelSetting(setting) {
  const separator = setting.lastIndexOf(":");
  const effort = setting.slice(separator + 1);

  if (separator > 0 && REASONING_EFFORTS.includes(effort)) {
    return { model: setting.slice(0, separator), reasoning: { effort } };
  }

  return { model: setting };
}
