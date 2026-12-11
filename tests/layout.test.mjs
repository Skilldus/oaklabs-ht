import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("interface and terminal fonts remain configurable in Herdr settings", async () => {
  const layout = JSON.parse(await readFile(new URL("../layouts/Mewltiplex.json", import.meta.url), "utf8"));

  assert.equal(Object.hasOwn(layout, "ui_font"), false);
  assert.equal(Object.hasOwn(layout, "font_weight"), false);
  assert.equal(Object.hasOwn(layout, "font"), false);
  assert.equal(Object.hasOwn(layout, "font_size"), false);
});

test("the usage panel sits beside terminals below the tab bar", async () => {
  const layout = JSON.parse(await readFile(new URL("../layouts/Mewltiplex.json", import.meta.url), "utf8"));
  const work = layout.children.find(child => child.id === "work");
  const tabs = work.children.find(child => child.id === "tabs");
  const body = work.children.find(child => child.id === "work-body");
  const panel = body.children.find(child => child.id === "panel");
  const stack = panel.children.find(child => child.id === "panel-body");

  assert.equal(tabs.size.px, 60);
  assert.ok(body.children.some(child => child.id === "main"));
  assert.equal(stack.children.find(child => child.id === "usage-panel").content.mod, "oaklabs-usage");
});
