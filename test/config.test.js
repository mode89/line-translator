import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { validateConfig } from "../src/config.js";
import { settings } from "./support/fakes.js";

it("defaults only omitted options and preserves model suffixes", () => {
  assert.deepEqual(validateConfig(settings), {
    ...settings, ip: "127.0.0.1", port: 27483, historyLength: 100
  });
  for (const port of [1, 65535]) {
    const config = {
      ...settings, ip: "::1", port, historyLength: 1, allowedGroupId: "G1"
    };
    assert.deepEqual(validateConfig(config), config);
  }
});

it("includes all supported settings in a usable example", async () => {
  const path = new URL("../config.example.json", import.meta.url);
  const example = JSON.parse(await readFile(path, "utf8"));
  assert.ok(example.allowedGroupId);
  assert.deepEqual(validateConfig(example), example);
});

it("reports all errors together without echoing values", () => {
  const config = {
    lineChannelSecret: "private", lineChannelAccessToken: ["private"],
    openRouterApiKey: "  ", allowedGroupID: "private", ip: "private",
    port: 0, historyLength: -1, allowedGroupId: null
  };
  assert.throws(() => validateConfig(config), error => {
    for (const key of [
      "lineChannelAccessToken", "openRouterApiKey", "openRouterModel",
      "allowedGroupID", "allowedGroupId", "ip", "port", "historyLength"
    ]) assert.match(error.message, new RegExp(`\\b${key}\\b`));
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
});

it("rejects malformed settings instead of coercing or defaulting", () => {
  for (const value of [null, 1, [], "string"]) {
    assert.throws(() => validateConfig(value), /JSON object/,
      `config: ${JSON.stringify(value)}`);
  }
});

it("requires nonempty strings for all required settings", () => {
  for (const key of Object.keys(settings)) {
    const config = { ...settings };
    delete config[key];
    assert.throws(() => validateConfig(config), new RegExp(key),
      `missing ${key}`);
    checkInvalidValues(key, ["", "  ", null]);
  }
});

it("rejects invalid optional settings", () => {
  checkInvalidValues("ip", [null, "localhost", "0.0.0.256", 1]);
  checkInvalidValues("port", [null, 0, 65536, 3.5, "80"]);
  checkInvalidValues("historyLength", [null, 0, -1, 2.5, "1"]);
  checkInvalidValues("allowedGroupId", [null, "", "  ", false]);
});

function checkInvalidValues(key, values) {
  for (const value of values) {
    assert.throws(() => validateConfig({ ...settings, [key]: value }),
      new RegExp(key), `${key}: ${JSON.stringify(value)}`);
  }
}
