import { View, div } from "gpui-kit";
import type { Context } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, exec, theme } from "herdr";

type Provider = "claude" | "codex";
type Quota = { used: number; resetMs: number | null };
type Snapshot = { session: Quota | null; week: Quota | null; observedAt: number; saved?: boolean };
type Reading = Snapshot | "loading" | "missing" | "node-error";

export function countdown(ms: number) {
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)} j ${hours % 24} h`;
  if (hours) return `${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
  return `${minutes} min`;
}

function measured(at: number) {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getDate())}/${two(d.getMonth() + 1)} à ${two(d.getHours())} h ${two(d.getMinutes())}`;
}

function expired(value: Quota, now: number, observedAt: number, windowMs: number) {
  return now >= (value.resetMs ?? observedAt + windowMs);
}

function card(provider: Provider, reading: Reading, now: number) {
  const t = theme();
  const card = v_flex().flex_none().p(16).gap(8).rounded(12).border(1).border_color(t.border).bg(t.surface)
    .child(div().text_size(16).font_semibold().child(provider === "claude" ? "Claude Code" : "Codex"));
  const muted = (text: string) => div().text_size(12).text_color(t.muted).child(text);
  if (typeof reading === "string") {
    const message = reading === "loading" ? "Lecture des quotas…"
      : reading === "node-error" ? "Lecture impossible. Vérifie que Node.js est accessible à Herdr."
      : provider === "claude" ? "En attente d’un relevé de ccstatusline."
      : "Quota indisponible. Vérifie la connexion du CLI Codex à ton compte ChatGPT.";
    return card.child(muted(message));
  }
  const { session, week, observedAt } = reading;
  const sessionActive = session && !expired(session, now, observedAt, 5 * 3600_000);
  card.child(muted("Session en cours"));
  if (sessionActive) {
    const color = session.used >= 90 ? t.blocked : session.used >= 75 ? t.working : t.done;
    card.child(h_flex().items_center().gap(6)
      .child(div().text_size(30).font_bold().child(`${session.used} %`)).child(muted("utilisés")))
      .child(div().w_full().h(7).rounded_full().overflow_hidden().bg(t.border)
        .child(div().w(`${session.used}%`).h(7).bg(color)))
      .child(div().text_size(14).font_medium().child(session.resetMs
        ? `Reset dans ${countdown(session.resetMs - now)}` : "Heure de reset indisponible"));
  } else {
    card.child(muted(session ? "Relevé expiré · en attente du prochain" : "Quota de session indisponible"));
  }
  const weekly = week && !expired(week, now, observedAt, 7 * 86400_000)
    ? `${week.used} %${week.resetMs ? ` · reset dans ${countdown(week.resetMs - now)}` : ""}`
    : week ? "relevé expiré" : "indisponible";
  return card.child(div().h(1).mt(4).bg(t.border))
    .child(muted(`Semaine · ${weekly}`))
    .child(div().text_size(11).text_color(t.dim).child(`${reading.saved ? "Relevé local" : "Relevé"} du ${measured(observedAt)}`));
}

export default class Usage extends View {
  private readings: Record<Provider, Reading> = { claude: "loading", codex: "loading" };
  private pending = new Set<Provider>();

  private refresh(cx: Context) {
    for (const provider of ["claude", "codex"] as const) {
      if (this.pending.has(provider)) continue;
      this.pending.add(provider);
      cx.spawn(async task => {
        try {
          const result = await exec("node", [`${appHome()}/mods/oaklabs-usage/read-usage.mjs`, provider], { timeout: 18_000 });
          this.readings[provider] = result.code === 0 ? JSON.parse(result.stdout) ?? "missing" : "node-error";
        } catch {
          this.readings[provider] = "node-error";
        } finally {
          this.pending.delete(provider);
          task.notify();
        }
      });
    }
  }

  override init(_initial: unknown, cx: Context) {
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(60_000, tick => this.refresh(tick));
    cx.timer.every(10_000, tick => tick.notify());
  }

  override render() {
    const t = theme();
    const now = Date.now();
    return v_flex().size_full().min_h(0).bg(t.chrome).border(1).border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(56).flex_none().px(16).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().font_bold().text_size(18).child("Consommation")))
      .child(v_flex().id("usage-cards").flex_1().min_h(0).overflow_y_scrollbar().p(12).gap(12)
        .child(card("claude", this.readings.claude, now))
        .child(card("codex", this.readings.codex, now)));
  }
}
