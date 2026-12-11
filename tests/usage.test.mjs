import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeUsage, codexUsage, readCodex, savedCodexUsage } from "../mods/oaklabs-usage/read-usage.mjs";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "oaklabs-usage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("Claude picks the newest readable account cache, including zero and partial quotas", async t => {
  const dir = await fixture(t);
  const legacy = join(dir, "usage.json");
  await writeFile(legacy, JSON.stringify({ sessionUsage: 98 }));
  await utimes(legacy, new Date(0), new Date(0));
  await writeFile(join(dir, "usage-abcd.json"), JSON.stringify({ sessionUsage: 0, sessionResetAt: "2026-12-07T12:00:00Z", weeklyUsage: null }));
  await writeFile(join(dir, "usage-1234.json"), "{");
  const reading = await claudeUsage(dir);
  assert.deepEqual(reading.session, { used: 0, resetMs: Date.UTC(2026, 11, 7, 12) });
  assert.equal(reading.week, null);
});

test("Codex reads account limits after initialization and selects the Codex bucket", async () => {
  const result = await readCodex(() => spawn(process.execPath, ["--input-type=module", "-e", `
    import { createInterface } from "node:readline";
    let initialized = false;
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.method === "initialize") console.log(JSON.stringify({id: request.id, result: {}}));
      if (request.method === "initialized") initialized = true;
      if (request.method === "account/rateLimits/read" && initialized) {
        console.log(JSON.stringify({ id: request.id, result: {
          rateLimits: {limitId: "other", primary: {usedPercent: 94}},
          rateLimitsByLimitId: {codex: {primary: {usedPercent: 7, resetsAt: 1234}, secondary: {usedPercent: 35, windowDurationMins: 10080}}}
        }}));
      }
    }`], { stdio: ["pipe", "pipe", "ignore"] }));
  assert.deepEqual(result.session, { used: 7, resetMs: 1234000 });
  assert.deepEqual(result.week, { used: 35, resetMs: null });
  assert.equal(codexUsage({ rateLimits: { limitId: "other", primary: { usedPercent: 99 } } }), null);
  assert.equal(codexUsage({ rateLimits: { primary: { usedPercent: 18, windowDurationMins: 10080 } } }).session, null);
});

test("offline Codex readings use the latest quota event across projects, ignoring unrelated buckets and partial writes", async t => {
  const root = await fixture(t);
  const dir = join(root, "sessions", "2026", "12", "07");
  await mkdir(dir, { recursive: true });
  const event = (hour, used, id) => JSON.stringify({
    type: "event_msg", timestamp: `2026-12-07T${hour}:00:00Z`,
    payload: { type: "token_count", rate_limits: { limit_id: id, primary: { used_percent: used, window_minutes: 300 } } },
  });
  await writeFile(join(dir, "rollout-one.jsonl"), event("09", 4, "codex"));
  await writeFile(join(dir, "rollout-two.jsonl"), [event("10", 11, "codex"), event("11", 98, "other"), "{"].join("\n"));
  const reading = await savedCodexUsage(root, new Date(2026, 11, 7, 12));
  assert.deepEqual(reading, { session: { used: 11, resetMs: null }, week: null, observedAt: Date.UTC(2026, 11, 7, 10), saved: true });
});
