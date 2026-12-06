import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultSettings, sanitizeSettings } from "../src/main/store.js";
import { THEMES } from "../src/shared/types.js";

test("every theme is kept and an unknown one falls back to the default", () => {
  const base = defaultSettings("C:/dl");
  for (const theme of THEMES) assert.equal(sanitizeSettings(base, { theme }).theme, theme);
  assert.equal(sanitizeSettings(base, { theme: "neon" as never }).theme, base.theme);
});

test("window opacity is clamped to 0-100", () => {
  const base = defaultSettings("C:/dl");
  assert.equal(sanitizeSettings(base, { glassTint: 250 }).glassTint, 100);
  assert.equal(sanitizeSettings(base, { glassTint: -5 }).glassTint, 0);
});
