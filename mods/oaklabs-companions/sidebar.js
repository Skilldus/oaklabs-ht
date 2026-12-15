// Adapted from Herdr's Agents mod (Apache-2.0, see NOTICE).
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout } from "herdr";
import { species } from "./catalog.js";
import { liveAgents, refreshCollection } from "./live.js";
import { AGENT_ICONS_KEY, level } from "./model.js";
import { milestone } from "./milestone.js";
import { sprite } from "./sprites.js";
import { portrait } from "./portraits.js";
import { agentStatusMark } from "./status.js";
function agentProps() { return (props() ?? {}); }
function find(node, id) {
    if (node?.id === id)
        return node;
    for (const child of node?.children ?? []) {
        const found = find(child, id);
        if (found)
            return found;
    }
    return null;
}
// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
    const width = find(layout(), "sidebar")?.size?.px;
    if (!narrow())
        setShared("sidebar.width", width);
    // Mods edited before the rail went by width still read the flag.
    setShared("sidebar.collapsed", !narrow());
    run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 296) : window()?.platform === "macos" ? 76 : 44 });
}
// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
function leadPanes(all) {
    const leads = new Map();
    for (const p of all) {
        if (!p.terminal)
            continue;
        const current = leads.get(p.tab);
        // First agent, else first focused terminal, else first terminal in the tab.
        if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused))))
            leads.set(p.tab, p);
    }
    return leads;
}
function title(tab, l) {
    const prog = l?.program?.name;
    const live = clean(l?.title);
    // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
    const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling = live && live !== (l && "address" in l ? l.address : l?.terminal) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
    return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const rankOfStatus = (status) => RANK[status ?? ""] ?? 0;
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
    const s = listed.get(k.address) ?? k.status;
    return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
// Claude's internal sub-agents have no terminal. Read their reported title/state:
// no process inspection, shell commands, or Claude-private files are needed.
function recordKids(terminal) {
    const records = terminal?.records;
    if (!terminal || terminal.state !== "live" || !records || typeof records !== "object" || Array.isArray(records))
        return [];
    const kids = [];
    for (const [id, value] of Object.entries(records)) {
        if (!value || typeof value !== "object" || Array.isArray(value))
            continue;
        const report = value;
        if (report.app !== "claude-code")
            continue;
        const status = report.state === "error" ? "blocked" : report.state;
        // Core may retain a finished helper's idle report until an explicit clear.
        // This list follows current work and requests for help, not session history.
        if (status !== "working" && status !== "blocked")
            continue;
        const name = typeof report.title === "string"
            ? report.title.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim() : "";
        kids.push({
            t: { address: `record-${JSON.stringify([terminal.address, id])}`, state: "live", status, name: name || `Sous-agent ${kids.length + 1}` },
            lines: [], recordOwner: terminal.address,
        });
    }
    return kids;
}
function recordSnapshot(all) {
    return JSON.stringify(all.flatMap(terminal => recordKids(terminal).map(({ t }) => [t.address, t.status, t.name])));
}
const SUB_STATUS = { working: "En cours", blocked: "Attend ton aide" };
const SORTS = [
    { id: "priority", label: "Priority", icon: "clock" },
    { id: "grouped", label: "Grouped by space", icon: "layers" },
];
// Keep these fills in sync with the space initials in oaklabs-spaces/main.js.
const SPACE_MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Attend ton aide", 3: "Terminé", 2: "En cours", 1: "Au repos" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };
function duration(ms) {
    const m = Math.floor(ms / 60000);
    if (m < 1)
        return "<1m";
    if (m < 60)
        return `${m}m`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}
// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
    if (!p?.icon)
        return null;
    return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}
export default class Agents extends View {
    init(_props, cx) {
        if (agentProps().sortMenu)
            return;
        this.folded = new Set();
        // The list draws its own Pop scrollbar: redraw it when the scroll position moves.
        this.listScroll = ScrollHandle.new();
        this.thumbKey = "";
        cx.timer.every(80, (cx) => { if (this.scrollKey() !== this.thumbKey)
            cx.notify(); });
        // Each agent's last state and when it changed (ms), kept across restarts.
        try {
            this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
        }
        catch {
            this.changed = {};
        }
        if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed))
            this.changed = {};
        try {
            this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
        }
        catch {
            this.pendingPins = [];
        }
        if (!Array.isArray(this.pendingPins))
            this.pendingPins = [];
        if (!this.pendingPins.length)
            localStorage.removeItem("pins");
        this.migratingPins = new Set();
        this.milestoneRanks = new Map();
        this.celebratingUntil = new Map();
        this.recordsSeen = "[]";
        // A child can stop after its parent has already returned to the prompt.
        // Check records independently of root status changes, without shell polling.
        cx.timer.every(1000, (cx) => {
            const next = recordSnapshot(terminals());
            if (next === this.recordsSeen)
                return;
            this.recordsSeen = next;
            cx.notify();
        });
        cx.timer.every(30000, (cx) => cx.notify());
        cx.timer.every(500, (cx) => {
            const now = Date.now();
            let expired = false;
            for (const [id, until] of this.celebratingUntil) {
                if (until <= now) {
                    this.celebratingUntil.delete(id);
                    expired = true;
                }
            }
            if (expired)
                cx.notify();
        });
    }
    // Stamps agents whose state changed. Done and idle count as one: looking at a
    // finished agent turns done into idle, and looking isn't the agent doing anything.
    track(list, now) {
        let dirty = false;
        for (const a of list) {
            const s = a.status === "done" ? "idle" : a.status;
            if (this.changed[a.address]?.s === s)
                continue;
            this.changed[a.address] = { s, at: now };
            dirty = true;
        }
        if (!dirty)
            return;
        // Gone and old: the list alone is empty right after a start.
        const listed = new Set(list.map((a) => a.address));
        for (const [k, c] of Object.entries(this.changed))
            if (!listed.has(k) && now - c.at > 30 * 86400000)
                delete this.changed[k];
        localStorage.setItem("changed", JSON.stringify(this.changed));
    }
    // Keep offline pins until their terminal returns, and keep each pending until
    // core echoes the label so a failed write doesn't erase the old pin.
    migratePins(all) {
        const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
        const pending = this.pendingPins.filter((address) => {
            const terminal = listed.get(address);
            if (!terminal)
                return true;
            if (terminal.labels?.["herdr.pinned"])
                return false;
            if (!this.migratingPins.has(address)) {
                this.migratingPins.add(address);
                run("terminal.pin", { terminal: address, pinned: true });
            }
            return true;
        });
        if (pending.length === this.pendingPins.length)
            return;
        this.pendingPins = pending;
        if (pending.length)
            localStorage.setItem("pins", JSON.stringify(pending));
        else
            localStorage.removeItem("pins");
    }
    since(a) {
        return this.changed[a.address]?.at ?? 0;
    }
    rank(a) {
        return RANK[a.status] ?? 0;
    }
    sortMenu(t) {
        const on = sortOf().id;
        return v_flex()
            .w_full()
            .p(5)
            .bg(t.popover)
            .text_size(12.8)
            .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
            .children(SORTS.map((s) => h_flex()
            .id(`sort-${s.id}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .text_color(t.foreground)
            .hover((el) => el.bg(t.hover))
            .on_click(() => {
            setShared("agents.sort", s.id);
            const overlay = agentProps().overlay;
            if (overlay)
                closeOverlay(overlay);
        })
            .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(s.label))
            .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
    }
    peek(addr) {
        run("terminal.peek", { terminal: addr });
    }
    // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
    tree(all, addr, lead = [], visited = new Set()) {
        if (visited.has(addr))
            return [];
        visited.add(addr);
        const kids = [
            ...all.filter((k) => k.parent === addr && k.state === "live" && !visited.has(k.address)).map(t => ({ t, lines: [] })),
            ...recordKids(all.find(k => k.address === addr)),
        ];
        return kids.flatMap((kid, i) => {
            const last = i === kids.length - 1;
            return [
                { ...kid, lines: [...lead, last ? "└" : "├"] },
                ...(kid.recordOwner ? [] : this.tree(all, kid.t.address, [...lead, last ? "" : "│"], visited)),
            ];
        });
    }
    subRow(t, s, shown, avatar) {
        const k = s.t;
        const st = kidStatus(k, this.listed);
        const name = k.name || k.template || k.program?.name || k.address;
        const pic = avatar ? image(avatar).id(`sub-sprite-${k.address}`).size(20).flex_none() : icon(k.program, 14, t.foreground);
        const on = k.address === shown;
        return h_flex()
            .id(`sub-${k.address}`)
            .ml(58)
            .mr(8)
            .my(2)
            .px(10)
            .rounded(10)
            .h(28)
            .flex_none()
            .gap(0)
            .items_center()
            .text_size(12.5)
            // Pop: a sub-agent is a yellow-orange chip.
            .font_weight(800)
            .bg("#FFE38B")
            .border_b(2)
            .border_color("#E0B419")
            .when(on, (el) => el.bg("#FFD23F"))
            .hover((s) => s.bg(on ? "#FFBE2E" : "#FFD23F"))
            .on_click(() => (s.recordOwner ? run("pane.focus", { terminal: s.recordOwner })
            : this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
            .child(div().mr(6).text_color("#6B4A05").child(s.lines.length > 1 ? "  ".repeat(s.lines.length - 1) + "↳" : "↳"))
            .children(pic ? [div().mr(8).child(pic)] : [])
            .child(div().flex_1().min_w(0).truncate().tooltip(name).text_color("#6B4A05").child(name))
            .when(Boolean(s.recordOwner), el => el.child(div().flex_none().mr(6).text_size(11).text_color(t.dim).child(SUB_STATUS[st ?? ""] ?? "")))
            .child(this.status({ status: st }, true));
    }
    scrollKey() {
        const s = this.listScroll;
        return `${Math.round(s.offset().y)}/${Math.round(s.viewport_size().height)}/${Math.round(s.content_size().height)}`;
    }
    // Always-visible scrollbar in the theme's colors: a thin track and a discreet thumb (the theme's dim color, translucent).
    scrollbar(t) {
        this.thumbKey = this.scrollKey();
        const view = this.listScroll.viewport_size().height;
        const content = this.listScroll.content_size().height;
        const track = div().absolute().top(4).bottom(4).right(2).w(4).rounded_full().bg(t.oak_track ?? t.border);
        if (view <= 0 || content <= view + 1)
            return track;
        const span = view - 8;
        const height = Math.max(24, span * view / content);
        const top = (span - height) * Math.min(1, this.listScroll.offset().y / (content - view));
        return track.child(div().absolute().left(0).w(4).top(top).h(height).rounded_full().bg(`${t.dim.slice(0, 7)}59`));
    }
    status(a, compact = false) {
        return agentStatusMark(a.status, compact);
    }
    render(cx) {
        const t = theme();
        if (agentProps().sortMenu)
            return this.sortMenu(t);
        const collapsed = narrow();
        const sort = sortOf();
        const spaceColors = (shared("space.colors") ?? {});
        let list = agents();
        this.listed = new Map(list.map((a) => [a.address, a.status]));
        const all = terminals();
        this.recordsSeen = recordSnapshot(all);
        const targets = liveAgents(list, all);
        const collection = refreshCollection(targets);
        for (const companion of collection.companions) {
            const rank = Number(milestone(companion.xp)?.mark ?? 0);
            const previous = this.milestoneRanks.get(companion.id);
            if (previous !== undefined && previous < 10 && rank === 10) {
                this.celebratingUntil.set(companion.id, Date.now() + 1800);
            }
            this.milestoneRanks.set(companion.id, rank);
        }
        const assigned = new Map(collection.companions.map(companion => [companion.terminal, companion]));
        const companions = new Map(targets.map(target => [target.agent.address, assigned.get(target.key)]));
        const usePortraits = shared(AGENT_ICONS_KEY) !== "sprites";
        const avatars = new Map([...companions].map(([address, companion]) => [address, companion
                ? usePortraits ? portrait(companion.pokemon, cx) ?? sprite(companion.pokemon, cx) : sprite(companion.pokemon, cx)
                : null]));
        this.migratePins(all);
        const shown = focused()?.agent;
        const now = Date.now();
        const children = new Map(list.map(a => [a.address, this.tree(all, a.address)]));
        // Roll up UI state only; collection XP above still uses the real parent turn.
        list = list.map(a => {
            const status = (children.get(a.address) ?? []).reduce((status, s) => {
                const child = kidStatus(s.t, this.listed);
                return rankOfStatus(child) > rankOfStatus(status) ? child : status;
            }, a.status);
            return status === a.status ? a : { ...a, status };
        });
        this.track(list, now);
        // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
        // it, it gets no row of its own, unless it's pinned.
        const nested = new Set(collapsed ? [] : list.flatMap((a) => (children.get(a.address) ?? []).filter(s => !s.recordOwner).map((s) => s.t.address)));
        list = list.filter((a) => a.pinned || !nested.has(a.address));
        const tabCounts = new Map();
        for (const a of list)
            tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
        const byPriority = sort.id === "priority";
        const urgency = new Map(list.map((a) => [a.address, this.rank(a)]));
        const rankOf = (a) => urgency.get(a.address) ?? 0;
        if (byPriority)
            list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
        const pinned = list.filter((a) => a.pinned);
        const rest = list.filter((a) => !a.pinned);
        list = [...pinned, ...rest];
        setAgentOrder(list.map((a) => a.address));
        const withKids = (a, i) => {
            const subs = collapsed ? [] : children.get(a.address) ?? [];
            const r = row(a, i, subs);
            if (this.folded.has(a.address))
                return [r];
            return [r, ...subs.map((s) => this.subRow(t, s, shown, avatars.get(s.t.address)))];
        };
        // The fold chevron; folded, the count too, colored by the most urgent one.
        const fold = (a, subs) => {
            const sts = subs.map((s) => kidStatus(s.t, this.listed));
            const top = sts.reduce((m, s) => (rankOfStatus(s) > rankOfStatus(m) ? s : m), null);
            const open = !this.folded.has(a.address);
            return div()
                .id(`fold-${a.address}`)
                .h(18)
                .px(3)
                .gap(3)
                .flex()
                .items_center()
                .rounded(4)
                .text_size(11)
                .text_color(open ? t.dim : t[top ?? ""] ?? t.dim)
                .cursor_pointer()
                .tooltip(`${open ? "Replier" : "Déplier"} · ${subs.length} sous-agent${subs.length > 1 ? "s" : ""}`)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => {
                cx.stop_propagation();
                open ? this.folded.add(a.address) : this.folded.delete(a.address);
                cx.notify();
            })
                .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
                .when(!open, (el) => el.child(String(subs.length)));
        };
        // A row reads "space \u00b7 detail": the detail is a tab someone named or the
        // agent's own title, never an automatic tab number unless two rows would
        // otherwise read the same.
        // Read the pane snapshot once: every host read copies the whole list into JS.
        const leads = leadPanes(panes());
        const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
        const labels = new Map(list.map(a => {
            const tab = tabs.get(a.tab);
            const many = (tabCounts.get(a.tab) ?? 0) > 1;
            return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
        }));
        const label = (a) => labels.get(a.address) ?? "";
        const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
        const seen = {};
        for (const a of list) {
            const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`;
            seen[k] = (seen[k] ?? 0) + 1;
        }
        for (const a of list) {
            if (detail.get(a.address) == null && (seen[`${a.space_name}\u0000`] ?? 0) > 1)
                detail.set(a.address, label(a));
        }
        const row = (a, i, subs = []) => {
            const spaceColor = spaceColors[a.space] ?? "ansi6";
            const spaceFill = spaceColor.startsWith("#") ? spaceColor : (SPACE_MARK[spaceColor] ?? t[spaceColor] ?? "#22a99a");
            const companion = companions.get(a.address);
            const stage = companion ? milestone(companion.xp) : null;
            const path = avatars.get(a.address);
            const portraitSize = path?.startsWith("data/oaklabs-companions/portraits/") ? 40 : 32;
            const pic = path ? image(path).id(`sprite-${a.address}`).size(portraitSize).flex_none() : icon(a.program, 20, t.foreground);
            const more = detail.get(a.address);
            // An agent on another machine (`vps/t7`) says which.
            const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
            if (collapsed) {
                return h_flex()
                    .id(`ag-${a.address}`)
                    .h(26)
                    .mx(6)
                    .px(2)
                    .rounded(6)
                    .flex_none()
                    .items_center()
                    .gap(4)
                    .when(a.focused, (el) => el.bg(t.selected))
                    .hover((s) => s.bg(t.hover))
                    .on_click(() => run("pane.focus", { pane: a.pane }))
                    .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
                    .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(a, true)));
            }
            const when = this.since(a);
            const idle = a.status === "idle" && !a.focused;
            const isPinned = a.pinned;
            const pin = div()
                .id(`pin-${a.address}`)
                .flex_none()
                .p(2)
                .rounded(4)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip(isPinned ? "Unpin" : "Pin to the top")
                .on_click((_e, cx) => {
                cx.stop_propagation();
                run("terminal.pin", { terminal: a.address, pinned: !isPinned });
                // The row moves away from under the pointer, and no hover-out comes.
                this.hovered = null;
                cx.notify();
            })
                .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
            // Under a space header the space goes without saying; an automatic tab number says nothing.
            // Without a space header above (priority, pinned) the row names its space.
            const full = byPriority || isPinned;
            const name = more ?? (full ? a.space_name || label(a) : (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a)));
            const context = [full ? a.space_name : null, a.program.name, machine].filter(Boolean).join(" · ");
            return h_flex()
                .id(`ag-${a.address}`)
                .relative()
                .px(10)
                .h(50)
                .flex_none()
                .rounded(14)
                .items_center()
                .gap(10)
                .when(a.focused, (el) => el.bg(t.selected).border_b(3).border_color(t.oak_select_edge ?? t.border))
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_hover((on, cx) => {
                if (on)
                    this.hovered = a.address;
                else if (this.hovered === a.address)
                    this.hovered = null;
                cx.notify();
            })
                .on_click(() => run("pane.focus", { pane: a.pane }))
                .child(div().id(`space-accent-${a.address}`).absolute().left(1).top(7).bottom(7).w(4).rounded(2).bg(spaceFill))
                .children(pic ? [div().id(`agent-fold-${a.address}`).relative().size(44).flex_none().rounded(14).bg(`${spaceFill}26`).flex().items_center().justify_center()
                    .when(companion !== undefined, el => {
                    if (!companion)
                        return el;
                    return el.tooltip(`${species(companion.pokemon).name} · Niv. ${level(companion.xp)}${stage ? ` · ${stage.label}` : ""} · ${a.program.name}`);
                })
                    .when(subs.length > 0, el => el.on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
                    cx.notify();
                })).child(pic)
                    .when(Boolean(stage && path), el => el.child(div().id(`milestone-agent-${a.address}`)
                    .absolute().right(-5).bottom(-4).size(21).flex().items_center().justify_center()
                    .when(Boolean(companion && (this.celebratingUntil.get(companion.id) ?? 0) > now), el => el.spin(900))
                    .tooltip(`${stage?.label} · palier atteint au niveau ${stage?.level}`)
                    .child(image(`mods/oaklabs-companions/badges/${stage?.mark ?? "1"}.png`).size(21))))] : [])
                .child(v_flex().flex_1().min_w(0).gap(4)
                .child(div().truncate().font_weight(800).text_size(14).line_height("18px").tooltip(name).text_color(idle ? t.muted : t.foreground).child(name))
                .child(div().truncate().text_size(12).line_height("16px").text_color(t.dim).tooltip(context).child(context)))
                .when(subs.length > 0, el => el.child(fold(a, subs)))
                .when(this.hovered === a.address, el => el.child(pin))
                .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
                .child(this.status(a, true));
        };
        // Groups in list order: spaces (grouped) or priority sections. Agents of a
        // space are next to each other in agents(), so neighbours make a group.
        const groups = pinned.length ? [{ id: "pinned", label: "Épinglés", status: null, members: pinned }] : [];
        for (const a of rest) {
            const r = rankOf(a) || 1;
            const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
            const last = groups.at(-1);
            if (last?.id === id)
                last.members.push(a);
            else
                groups.push({ id, label: byPriority ? SECTION[r] ?? "Idle" : a.space_name || "", status: byPriority ? SECTION_STATUS[r] ?? null : null, members: [a] });
        }
        // A group's header; it folds the group. Folded, it says how many and the most urgent state.
        const header = (g) => {
            const open = !this.folded.has(g.id);
            const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), "idle");
            return h_flex()
                .id(g.id)
                .px(10)
                .pt(14)
                .pb(6)
                .h(52)
                .flex_none()
                .gap(6)
                .items_center()
                .text_size(12)
                .font_weight(800)
                .cursor_pointer()
                .hover((s) => s.text_color(t.foreground))
                .on_click((_e, cx) => {
                open ? this.folded.add(g.id) : this.folded.delete(g.id);
                cx.notify();
            })
                // A space's header is a chip tinted with the space color.
                .when(!byPriority && g.id !== "pinned", el => {
                const sc = spaceColors[g.members[0]?.space ?? ""] ?? "ansi6";
                const fill = sc.startsWith("#") ? sc : (SPACE_MARK[sc] ?? t[sc] ?? "#22a99a");
                return el.child(div().flex_none().px(10).py(3).rounded_full().bg(`${fill}33`).text_color(t.foreground).truncate().child(g.label));
            })
                .when(byPriority || g.id === "pinned", el => el.child(div().truncate().text_color(g.status ? t[g.status] : t.dim).child(g.label)))
                .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
                .child(div().flex_1())
                .when(!open, (el) => el
                .when(!byPriority && top && top !== "idle", (el) => el.child(this.status({ status: top }, true)))
                .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
        };
        const rows = collapsed
            ? list.flatMap(withKids)
            : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);
        return v_flex()
            .size_full()
            .min_h(0)
            .bg(t.chrome)
            .font_family("Nunito")
            .text_size(13)
            .when(!collapsed, (el) => el.child(h_flex()
            .pl(22)
            .pr(16)
            .h(48)
            .flex_none()
            .items_center()
            .justify_between()
            .child(h_flex().gap(8).items_center()
            .child(div().font_family("Baloo 2").font_weight(800).text_size(19).text_color(t.foreground).child("Agents"))
            .child(div().px(8).py(1).rounded_full().bg(t.solid).font_semibold().text_size(11).text_color(t.solid_foreground).child(String(list.length))))
            .child(div()
            .id("ag-sort")
            .size(30)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(10)
            .bg("#FFD8AD")
            .border_b(3)
            .border_color("#E9A766")
            .text_color("#8A3B00")
            .hover((s) => s.bg("#FFCB94"))
            .on_click(() => openOverlay({ mod: "oaklabs-companions", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
            .tooltip(`Sort agents: ${sort.label}`)
            .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)))))
            .when(list.length === 0 && !collapsed, (el) => el.child(div().px(22).text_size(13).text_color(t.dim).child("Les agents apparaissent ici lorsqu’ils signalent leur état.")))
            .child(v_flex().relative().flex_1().min_h(0)
            .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 12).gap(4).overflow_y_scroll().track_scroll(this.listScroll).children(rows))
            .when(!collapsed, (el) => el.child(this.scrollbar(t))))
            .when(collapsed, (el) => el.child(h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(div()
            .id("collapse")
            .text_size(13)
            .text_color(t.dim)
            .hover((s) => s.text_color(t.foreground))
            .on_click(toggleSidebar)
            .child("»"))));
    }
}
