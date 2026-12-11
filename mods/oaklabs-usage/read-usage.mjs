// Runs in local Node.js, outside Herdr's mod runtime. Only quota fields go to stdout.
import { spawn } from "node:child_process";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

function quota(used, resetMs) {
  if (!Number.isFinite(used) || used < 0 || used > 100) return null;
  return { used, resetMs: Number.isFinite(resetMs) && resetMs > 0 ? resetMs : null };
}

export async function claudeUsage(folder = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "ccstatusline")) {
  const files = (await readdir(folder)).filter(name => /^usage(?:-[a-f0-9]+)?\.json$/i.test(name));
  const candidates = await Promise.all(files.map(async name => {
    try {
      const path = join(folder, name);
      const { mtimeMs: observedAt } = await stat(path);
      const data = JSON.parse(await readFile(path, "utf8"));
      const session = quota(data.sessionUsage, Date.parse(data.sessionResetAt));
      const week = quota(data.weeklyUsage, Date.parse(data.weeklyResetAt));
      if (session || week) return { session, week, observedAt };
    } catch { /* A status-line update can replace the file while reading it. */ }
  }));
  return candidates.filter(Boolean).sort((a, b) => b.observedAt - a.observedAt)[0] ?? null;
}

export function codexUsage(result, observedAt = Date.now()) {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  if (!limits || (limits.limitId && limits.limitId !== "codex")) return null;
  const windows = [limits.primary, limits.secondary].filter(Boolean);
  const weekWindow = windows.find(w => w.windowDurationMins === 10080)
    ?? (limits.secondary?.windowDurationMins == null ? limits.secondary : null);
  const sessionWindow = limits.primary !== weekWindow ? limits.primary : null;
  const session = quota(sessionWindow?.usedPercent, sessionWindow?.resetsAt * 1000);
  const week = quota(weekWindow?.usedPercent, weekWindow?.resetsAt * 1000);
  return session || week ? { session, week, observedAt } : null;
}

// Take only quota events from the tail of recent local CLI rollouts.
// Large conversations and older archives need not be loaded to open the panel.
export async function savedCodexUsage(root = process.env.CODEX_HOME || join(homedir(), ".codex"), now = new Date()) {
  const files = [];
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(now);
    date.setDate(date.getDate() - offset);
    const directory = join(root, "sessions", String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0"));
    const names = await readdir(directory).catch(() => []);
    for (const name of names.filter(n => n.startsWith("rollout-") && n.endsWith(".jsonl"))) {
      const path = join(directory, name);
      const info = await stat(path).catch(() => null);
      if (info?.isFile()) files.push({ path, modified: info.mtimeMs });
    }
  }
  let latest = null;
  for (const file of files.sort((a, b) => b.modified - a.modified).slice(0, 12)) {
    if (latest && file.modified < latest.observedAt) break;
    const handle = await open(file.path, "r").catch(() => null);
    if (!handle) continue;
    try {
      const { size } = await handle.stat();
      const tail = Buffer.alloc(Math.min(size, 512 * 1024));
      const { bytesRead } = await handle.read(tail, 0, tail.length, size - tail.length);
      for (const line of tail.toString("utf8", 0, bytesRead).split("\n").reverse()) {
        if (!line.includes('"token_count"') || !line.includes('"rate_limits"')) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.type !== "event_msg" || event.payload?.type !== "token_count") continue;
        const limits = event.payload.rate_limits;
        const observedAt = Date.parse(event.timestamp);
        if (!limits || !Number.isFinite(observedAt) || (latest && observedAt <= latest.observedAt)) continue;
        const convert = w => w && ({ usedPercent: w.used_percent, resetsAt: w.resets_at, windowDurationMins: w.window_minutes });
        const snapshot = codexUsage({ rateLimits: { limitId: limits.limit_id, primary: convert(limits.primary), secondary: convert(limits.secondary) } }, observedAt);
        if (snapshot) {
          latest = { ...snapshot, saved: true };
          break;
        }
      }
    } finally { await handle.close(); }
  }
  return latest;
}

export async function readCodex(start = spawn) {
  // npm installs codex.cmd on Windows. The command line is constant and contains no user input.
  const win = process.platform === "win32";
  const child = start(win ? "cmd.exe" : "codex", win ? ["/d", "/c", "codex app-server"] : ["app-server"], {
    cwd: homedir(), stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  return new Promise((accept, reject) => {
    const timer = setTimeout(() => finish(null, new Error("Codex timeout")), 12000);
    let finished = false;
    function finish(value, error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end(); // EOF shuts down the stdio server and its CLI launcher.
      if (error) reject(error);
      else accept(value);
    }
    const send = message => child.stdin.write(JSON.stringify(message) + "\n");
    child.once("error", err => finish(null, err));
    child.stdin.on("error", err => finish(null, err));
    child.once("close", () => finish(null, new Error("Codex closed")));
    lines.on("line", line => {
      if (finished) return;
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply.id !== 1 && reply.id !== 2) return;
      if (reply.error) return finish(null, new Error("Codex quota unavailable"));
      if (reply.id === 1) {
        send({ method: "initialized" });
        send({ id: 2, method: "account/rateLimits/read" });
      } else {
        finish(codexUsage(reply.result));
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "mewltiplex", version: "1.0" }, capabilities: {} } });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const readers = new Map([["claude", claudeUsage], ["codex", async () =>
    await readCodex().catch(() => null) ?? await savedCodexUsage()]]);
  const read = readers.get(process.argv[2]);
  if (!read) process.exitCode = 1;
  else console.log(JSON.stringify(await read().catch(() => null)));
}
