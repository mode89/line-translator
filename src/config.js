import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

export const dataDir = join(homedir(), ".local/share/line-translator");
const defaults = { ip: "127.0.0.1", port: 27483, historyLength: 100 };
const required = [
  "lineChannelSecret", "lineChannelAccessToken",
  "openRouterApiKey", "openRouterModel"
];
const known = new Set([
  ...required, ...Object.keys(defaults), "allowedGroupId"
]);

export async function readConfig() {
  const path = join(dataDir, "config.json");
  let settings;
  try {
    const bytes = await readFile(path);
    const decoder = new TextDecoder("utf8", { fatal: true });
    settings = JSON.parse(decoder.decode(bytes));
  } catch (error) {
    throw new Error(`${path}: ${error.code ?? "invalid JSON"}`);
  }
  try {
    return validateConfig(settings);
  } catch (error) {
    throw new Error(`${path}: ${error.message}`);
  }
}

export function validateConfig(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("Expected a JSON object");
  }
  const config = { ...defaults, ...settings };
  const errors = [];
  for (const key of Object.keys(settings)) {
    if (!known.has(key)) errors.push(`Unknown setting ${JSON.stringify(key)}`);
  }

  function checkString(key) {
    if (typeof config[key] !== "string" || !config[key].trim()) {
      errors.push(`${key} must be a nonempty string`);
    }
  }
  for (const key of required) checkString(key);
  if (Object.hasOwn(settings, "allowedGroupId")) checkString("allowedGroupId");

  const { ip, port, historyLength } = config;
  if (typeof ip !== "string" || !isIP(ip)) {
    errors.push("ip must be an IP address");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push("port must be an integer from 1 to 65535");
  }
  if (!Number.isInteger(historyLength) || historyLength < 1) {
    errors.push("historyLength must be a positive integer");
  }
  if (errors.length) throw new Error(errors.join("; "));
  return config;
}
