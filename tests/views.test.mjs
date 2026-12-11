import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

function element(kind = "div", path) {
  const node = { kind, path, content: [], attributes: {} };
  return new Proxy(node, {
    get(target, key, receiver) {
      if (key === "child") return child => { target.content.push(child); return receiver; };
      if (key === "children") return children => { target.content.push(...children); return receiver; };
      if (key === "when") return (condition, branch) => condition ? branch(receiver) : receiver;
      if (key in target) return target[key];
      return (...args) => { target.attributes[key] = args; return receiver; };
    },
  });
}

function nodes(root) {
  return [root, ...root.content.flatMap(child => typeof child === "string" ? [] : nodes(child))];
}

function find(root, id) {
  const node = nodes(root).find(item => item.attributes.id?.[0] === id);
  assert.ok(node, `Missing UI element ${id}`);
  return node;
}

function labels(root) {
  return nodes(root).flatMap(item => item.content.filter(child => typeof child === "string"));
}

async function harness(usageReadings = {}) {
  const context = createContext({ localStorage: { getItem: () => null, setItem() {}, removeItem() {} } });
  const shared = new Map();
  const calls = [];
  const unavailableSprites = new Set();
  const unavailablePortraits = new Set();
  const portraitRequests = [];
  const spawned = [];
  const timers = [];
  let notifications = 0;
  let sidebarWidth = null;
  let panelLayout = null;
  let props = {};
  const program = { name: "Claude Code", agent: true, icon: "mods/program/claude.svg", tint: true };
  const agents = [1, 2].map(index => ({
    address: `t${index}`, pane: `pane-${index}`, tab: `tab-${index}`, program, space_name: `Projet ${index}`, status: "idle",
  }));
  const spaces = [{ id: "space-1", active: true, tabs: [1, 2].map(index => ({
    id: `tab-${index}`, name: `Agent ${index}`, named: true, active: index === 1, status: "idle",
  })) }];
  const terminals = agents.map(agent => ({ address: agent.address, created_ms: 100, state: "live" }));
  const companions = Array.from({ length: 19 }, (_, index) => ({
    id: index + 1, pokemon: index === 0 ? 151 : index === 1 ? 150 : 25, xp: 0,
    terminal: index < 2 ? JSON.stringify([`t${index + 1}`, 100]) : undefined,
    program: program.name, space: `Projet ${index + 1}`, pending: index === 0 ? ["mission-1"] : [],
  }));
  shared.set("oaklabs.companions.v1", { nextId: 20, companions, completedTurns: {} });
  const colors = Object.fromEntries(["popover", "foreground", "muted", "border", "surface", "raised", "accent",
    "selected", "hover", "working", "blocked", "idle", "done"].map(key => [key, "#334455"]));
  const scroll = {
    scroll_to_item(index) { calls.push(["scroll", index]); },
    offset: () => ({ x: 0, y: 0 }),
    content_size: () => ({ width: 0, height: 0 }),
    viewport_size: () => ({ width: 0, height: 0 }),
  };
  const cx = { focus_handle: () => ({ focus() {} }), notify() { notifications++; }, timer: { every(ms, callback) { timers.push({ ms, callback }); } }, write_to_clipboard(text) { calls.push(["clipboard", text]); }, stop_propagation() {},
    spawn(work) { spawned.push(work({ notify() {} })); } };
  const mocks = {
    "gpui-kit": { View: class {}, div: () => element(), image: path => element("image", path), svg: path => element("svg", path) },
    "gpui-base": { h_flex: () => element(), v_flex: () => element(), ScrollHandle: { new: () => scroll } },
    herdr: {
      props: () => props, theme: () => colors, checking: () => false, appHome: () => "/home/test",
      agents: () => agents, terminals: () => terminals, spaces: () => spaces, focused: () => ({ pane: "pane-2" }),
      panes: () => agents.map(agent => ({ ...agent, terminal: agent.address, cwd: "/projects/oaklabs", name: null })),
      home: () => "/home/test", layout: () => panelLayout ?? (sidebarWidth === null ? null : { id: "sidebar", size: { px: sidebarWidth } }), window: () => null, settings: () => ({ zoom: 1 }),
      openOverlay: spec => calls.push(["open", spec]),
      shared: key => shared.get(key), setShared: (key, value) => shared.set(key, value),
      setAgentOrder: () => {},
      exec: async (_command, args) => {
        calls.push(["exec", _command, args]);
        if (_command === "node") return { code: 0, stdout: JSON.stringify(usageReadings[args.at(-1)] ?? null) };
        return { code: [...unavailableSprites].some(pokemon => args.at(-1).includes(`/${pokemon}.`)) ? 1 : 0 };
      },
      closeOverlay: id => calls.push(["close", id]), run: (...args) => {
        calls.push(["run", ...args]);
        const [command, options] = args;
        if (!panelLayout) return;
        const panel = panelLayout.children.find(child => child.id === "panel");
        if (command === "layout.show" && options.id === "panel") panel.hidden = false;
        if (command === "layout.hide" && options.id === "panel") panel.hidden = true;
        if (command === "layout.select" && options.stack === "panel-body") panel.children[0].active = options.child;
      },
    },
    sprites: { sprite: pokemon => unavailableSprites.has(pokemon) ? null : `sprites/${pokemon}.gif` },
    portraits: { portrait: pokemon => {
      portraitRequests.push(pokemon);
      return unavailablePortraits.has(pokemon) ? null : `data/oaklabs-companions/portraits/${pokemon}.png`;
    } },
  };
  const modules = new Map();
  async function load(id) {
    if (modules.has(id)) return modules.get(id);
    const mock = mocks[id];
    const module = mock
      ? new SyntheticModule(Object.keys(mock), function () {
        for (const [key, value] of Object.entries(mock)) this.setExport(key, value);
      }, { context, identifier: id })
      : new SourceTextModule(await readFile(new URL(id), "utf8"), { context, identifier: id });
    modules.set(id, module);
    await module.link((specifier, referencing) => load(
      specifier === "./sprites.js" ? "sprites" : specifier === "./portraits.js" ? "portraits" : mocks[specifier] ? specifier : new URL(specifier, referencing.identifier).href,
    ));
    return module;
  }
  const boxModule = await load(new URL("../mods/oaklabs-companions/box.js", import.meta.url).href);
  await boxModule.evaluate();
  const toastModule = await load(new URL("../mods/oaklabs-companions/toast.js", import.meta.url).href);
  await toastModule.evaluate();
  const paneModule = await load(new URL("../mods/oaklabs-pane/main.js", import.meta.url).href);
  await paneModule.evaluate();
  const tabsModule = await load(new URL("../mods/oaklabs-tabs/main.js", import.meta.url).href);
  await tabsModule.evaluate();
  const usageModule = await load(new URL("../mods/oaklabs-usage/main.js", import.meta.url).href);
  await usageModule.evaluate();
  const sidebarModule = await load(new URL("../mods/oaklabs-companions/sidebar.js", import.meta.url).href);
  await sidebarModule.evaluate();
  const settingsModule = await load(new URL("../mods/oaklabs-companions/settings.js", import.meta.url).href);
  await settingsModule.evaluate();
  const brandModule = await load(new URL("../mods/oaklabs-brand/main.js", import.meta.url).href);
  await brandModule.evaluate();
  const mainModule = await load(new URL("../mods/oaklabs-companions/main.js", import.meta.url).href);
  await mainModule.evaluate();
  return { box: new boxModule.namespace.Box(cx), Toast: toastModule.namespace.Toast, Pane: paneModule.namespace.default,
    Tabs: tabsModule.namespace.default, Usage: usageModule.namespace.default, Agents: sidebarModule.namespace.default, AppSettings: settingsModule.namespace.AppSettings,
    Brand: brandModule.namespace.default, Companions: mainModule.namespace.default, shared, calls, cx,
    unavailableSprites, unavailablePortraits, portraitRequests, spawned, agents, terminals, timers,
    notificationCount() { return notifications; },
    setSidebarWidth(value) { sidebarWidth = value; },
    setPanelLayout() { panelLayout = { id: "root", children: [
      { id: "sidebar", size: { px: 296 } },
      { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files" }] },
    ] }; },
    setProps(value) { props = value; },
    setAgentStatus(address, status) { agents.find(agent => agent.address === address).status = status; } };
}

test("the full collection includes active and reserve companions beyond the former page limit", async () => {
  const { box, cx, calls } = await harness();
  const tree = box.render(cx);
  assert.equal(nodes(tree).filter(node => /^companion-\d+$/.test(node.attributes.id?.[0] ?? "")).length, 19);
  assert.ok(labels(tree).includes("Projet 19"));
  assert.match(find(tree, "pokedex-sprite-1").attributes.tooltip[0], /Mew · Fabuleux\n.+microscope/);
  assert.equal(find(tree, "rarity-1").attributes.tooltip[0], "Fabuleux");
  assert.equal(find(tree, "rarity-2").attributes.tooltip[0], "Légendaire");
  for (let row = 0; row < 9; row++) {
    box.render(cx).attributes.on_key_down[0]({ key: "down" }, cx);
  }
  assert.deepEqual(calls.at(-1), ["scroll", 9]);

  find(tree, "box-tab-reserve").attributes.on_click[0](null, cx);
  assert.equal(nodes(box.render(cx)).filter(node => /^companion-\d+$/.test(node.attributes.id?.[0] ?? "")).length, 17);
  find(box.render(cx), "box-tab-active").attributes.on_click[0](null, cx);
  assert.equal(nodes(box.render(cx)).filter(node => /^companion-\d+$/.test(node.attributes.id?.[0] ?? "")).length, 2);
});

test("opening the collection settles unclaimed XP without a validation action", async () => {
  const { box, cx, shared } = await harness();
  const tree = box.render(cx);
  assert.equal(shared.get("oaklabs.companions.v1").companions[0].xp, 25);
  assert.ok(!nodes(tree).some(node => node.attributes.id?.[0] === "claim-mission"));
  box.render(cx);
  assert.equal(shared.get("oaklabs.companions.v1").companions[0].xp, 25);
});

test("a milestone appears on the card without replacing the rarity badge", async () => {
  const { box, cx, shared } = await harness();
  const collection = shared.get("oaklabs.companions.v1");
  shared.set("oaklabs.companions.v1", {
    ...collection, companions: collection.companions.map((item, index) => index === 0
      ? { ...item, xp: 400, pending: [] } : item),
  });
  const tree = box.render(cx);
  assert.match(find(tree, "milestone-card-1").attributes.tooltip[0], /Aventurier/);
  assert.equal(find(tree, "milestone-card-1").content[0].path, "mods/oaklabs-companions/badges/4.png");
  assert.equal(find(tree, "rarity-1").attributes.tooltip[0], "Fabuleux");
  assert.ok(labels(tree).includes("Niv. 5 · Aventurier"));
});

test("the final League milestone keeps its full name in the card detail", async () => {
  const { box, cx, shared } = await harness();
  const collection = shared.get("oaklabs.companions.v1");
  shared.set("oaklabs.companions.v1", {
    ...collection, companions: collection.companions.map((item, index) => index === 0
      ? { ...item, xp: 3400, pending: [] } : item),
  });
  const tree = box.render(cx);
  assert.equal(find(tree, "milestone-card-1").attributes.tooltip[0], "Maître de la Ligue · palier atteint au niveau 35");
  assert.equal(find(tree, "milestone-card-1").content[0].path, "mods/oaklabs-companions/badges/10.png");
  assert.ok(labels(tree).includes("Niv. 35 · Maître de la Ligue"));
  assert.equal(find(tree, "rarity-1").attributes.tooltip[0], "Fabuleux");
});

test("pane controls keep their target when the toolbar adapts to a narrow split", async () => {
  const state = await harness();
  const { Pane, cx, calls } = state;
  state.setProps({ pane: "pane-1" });
  const pane = new Pane();
  const wide = pane.render();
  assert.ok(labels(wide).includes("/projects/oaklabs"));
  find(wide, "ph-r-pane-1").attributes.on_click[0](null, cx);
  assert.equal(calls.at(-1)[1], "pane.split");
  assert.equal(calls.at(-1)[2].pane, "pane-1");
  assert.equal(calls.at(-1)[2].direction, "right");
  wide.attributes.on_size_change[0]({ width: 240 }, cx);
  const narrow = pane.render();
  assert.ok(!nodes(narrow).some(node => node.attributes.id?.[0] === "ph-r-pane-1"));
  find(narrow, "ph-menu-pane-1").attributes.on_click[0](null, cx);
  const opened = calls.at(-1);
  assert.equal(opened[0], "open");
  assert.equal(opened[1].mod, "menu");
  assert.equal(opened[1].props.target.pane, "pane-1");
  assert.equal(opened[1].props.target.terminal, "t1");
});

test("tab icons show the agent sprite without a milestone badge and keep the program icon as fallback", async () => {
  const { Tabs, shared, cx, unavailableSprites, spawned } = await harness();
  shared.set("oaklabs.companions.panes", { "pane-1": { pokemon: 151, level: 5 }, "pane-2": { pokemon: 150, level: 3 } });
  shared.set("oaklabs.companions.sprites", { 151: "gif", 150: "gif" });
  unavailableSprites.add(150);
  const tabs = new Tabs();
  tabs.init();
  const first = tabs.render(cx);
  assert.equal(nodes(find(first, "tab-tab-1")).find(node => node.kind === "svg")?.path, "mods/program/claude.svg");
  await Promise.all(spawned);
  const tree = tabs.render(cx);
  const sprite = find(tree, "tab-sprite-tab-1");
  assert.equal(sprite.path, "data/oaklabs-companions/sprites/151.gif");
  assert.equal(sprite.attributes.size[0], 24);
  assert.ok(!nodes(find(tree, "tab-tab-1")).some(node => /badge|milestone/.test(node.attributes.id?.[0] ?? "")));
  assert.equal(nodes(find(tree, "tab-tab-2")).find(node => node.kind === "svg")?.path, "mods/program/claude.svg");
});

test("agent status markers distinguish quests, requests, work and rest in both sidebar widths", async () => {
  const { Agents } = await harness();
  const view = new Agents();
  for (const compact of [false, true]) {
    const done = view.status({ status: "done" }, compact);
    const blocked = view.status({ status: "blocked" }, compact);
    const working = view.status({ status: "working" }, compact);
    const idle = view.status({ status: "idle" }, compact);
    assert.ok(labels(done).includes("!"));
    assert.ok(labels(blocked).includes("?"));
    assert.ok(labels(working).includes("✦"));
    assert.equal(labels(idle).filter(label => label === "z").length, 3);
    assert.equal(done.attributes.tooltip[0], "Nouveauté · tour terminé");
    assert.equal(blocked.attributes.tooltip[0], "Besoin de toi");
    assert.equal(working.attributes.tooltip[0], "Quête en cours");
    assert.equal(idle.attributes.tooltip[0], "Au repos");
    assert.equal(done.attributes.size[0], compact ? 15 : 22);
    assert.ok(nodes(working).some(node => node.attributes.spin?.[0] === 1800));
  }
});

test("agent rows keep priority-sized status markers when grouped by space", async () => {
  const { Agents, cx, shared } = await harness();
  for (const sort of ["priority", "grouped"]) {
    shared.set("agents.sort", sort);
    const view = new Agents();
    view.init({}, cx);
    const row = find(view.render(cx), "ag-t1");
    const status = nodes(row).find(node => node.attributes.tooltip?.[0] === "Au repos");
    assert.equal(status?.attributes.h?.[0], 15, `${sort} status height`);
  }
});

const recordRow = (tree, terminal, id) => find(tree, `sub-record-${JSON.stringify([terminal, id])}`);

test("Claude records show compact states, fold with their count, and focus the real parent", async () => {
  const { Agents, cx, terminals, shared, calls } = await harness();
  const taskTitle = "Analyser la structure et les dépendances du projet";
  terminals[0].records = {
    first: { app: "claude-code", state: "working", title: ` \n${taskTitle}\t\u0000 ` },
    second: { app: "claude-code", state: "blocked", title: { invalid: true } },
    third: { app: "claude-code", state: "working", title: " \t\n " },
  };
  const view = new Agents();
  view.init({}, cx);
  for (const sort of ["priority", "grouped"]) {
    shared.set("agents.sort", sort);
    const tree = view.render(cx);
    assert.deepEqual(labels(recordRow(tree, "t1", "first")).slice(0, 3), ["↳", taskTitle, "En cours"]);
    assert.equal(nodes(recordRow(tree, "t1", "first")).find(node => node.content.includes(taskTitle)).attributes.tooltip[0], taskTitle);
    assert.ok(nodes(recordRow(tree, "t1", "first")).some(node => node.attributes.spin?.[0] === 1800));
    assert.ok(labels(recordRow(tree, "t1", "second")).includes("Attend ton aide"));
    assert.ok(labels(recordRow(tree, "t1", "third")).includes("En cours"));
    assert.ok(labels(recordRow(tree, "t1", "second")).includes("Sous-agent 2"));
    assert.ok(labels(recordRow(tree, "t1", "third")).includes("Sous-agent 3"));
    assert.ok(nodes(find(tree, "ag-t1")).some(node => node.attributes.tooltip?.[0] === "Besoin de toi"));
    assert.equal(find(tree, "sprite-t1").path, "data/oaklabs-companions/portraits/151.png");
    recordRow(tree, "t1", "first").attributes.on_click[0]();
    assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["run", "pane.focus", { terminal: "t1" }]);

    find(tree, "fold-t1").attributes.on_click[0](null, cx);
    const folded = view.render(cx);
    assert.ok(!nodes(folded).some(node => node.attributes.id?.[0]?.startsWith("sub-record-")));
    assert.ok(labels(find(folded, "fold-t1")).includes("3"));
    assert.equal(find(folded, "fold-t1").attributes.tooltip[0], "Déplier · 3 sous-agents");
    find(folded, "fold-t1").attributes.on_click[0](null, cx);
  }
  assert.ok(!calls.some(call => call[0] === "exec" || call[1] === "terminal.peek"));
});

test("record removal restores the parent state without awarding a completion or keeping stale rows", async () => {
  const { Agents, cx, terminals, shared } = await harness();
  const view = new Agents();
  view.init({}, cx);
  view.render(cx);
  const collection = JSON.stringify(shared.get("oaklabs.companions.v1"));
  terminals[0].records = { task: { app: "claude-code", state: "working" } };
  let tree = view.render(cx);
  assert.ok(nodes(find(tree, "ag-t1")).some(node => node.attributes.tooltip?.[0] === "Quête en cours"));
  assert.ok(nodes(find(tree, "sec-2")).length);
  terminals[0].records = {};
  tree = view.render(cx);
  assert.ok(!nodes(tree).some(node => node.attributes.id?.[0] === "fold-t1"));
  assert.ok(nodes(find(tree, "ag-t1")).some(node => node.attributes.tooltip?.[0] === "Au repos"));
  assert.equal(JSON.stringify(shared.get("oaklabs.companions.v1")), collection);
});

test("the final record disappears on idle or done without waiting for core to clear it", async () => {
  const { Agents, cx, terminals, shared } = await harness();
  const view = new Agents();
  view.init({}, cx);
  view.render(cx);
  const collection = JSON.stringify(shared.get("oaklabs.companions.v1"));
  for (const sort of ["priority", "grouped"]) {
    shared.set("agents.sort", sort);
    for (const finalState of ["idle", "done", "clear"]) {
      terminals[0].records = { last: { app: "claude-code", state: "working" } };
      recordRow(view.render(cx), "t1", "last");
      terminals[0].records.last.state = finalState;
      const tree = view.render(cx);
      assert.ok(!nodes(tree).some(node => node.attributes.id?.[0]?.startsWith("sub-record-")));
      assert.ok(!nodes(tree).some(node => node.attributes.id?.[0] === "fold-t1"));
      assert.ok(nodes(find(tree, "ag-t1")).some(node => node.attributes.tooltip?.[0] === "Au repos"));
    }
  }
  assert.equal(JSON.stringify(shared.get("oaklabs.companions.v1")), collection);
});

test("record-only changes request a refresh even after the parent has returned to the prompt", async () => {
  const { Agents, cx, terminals, agents, calls, timers, notificationCount } = await harness();
  const view = new Agents();
  view.init({}, cx);
  agents[0].status = "done";
  view.render(cx);
  const refresh = timers.find(timer => timer.ms === 1000)?.callback;
  assert.ok(refresh);
  const before = notificationCount();
  refresh(cx);
  assert.equal(notificationCount(), before, "unchanged snapshots do not redraw");
  terminals[0].records = { background: { app: "claude-code", state: "working", title: "Continue background work" } };
  refresh(cx);
  assert.equal(notificationCount(), before + 1);
  recordRow(view.render(cx), "t1", "background");
  terminals[0].records.background.state = "idle";
  refresh(cx);
  assert.equal(notificationCount(), before + 2);
  assert.ok(!nodes(view.render(cx)).some(node => node.attributes.id?.[0] === "fold-t1"));
  terminals[0].records.background.state = "blocked";
  refresh(cx);
  recordRow(view.render(cx), "t1", "background");
  terminals[0].records = {};
  refresh(cx);
  assert.equal(notificationCount(), before + 4);
  assert.ok(!nodes(view.render(cx)).some(node => node.attributes.id?.[0] === "fold-t1"));
  refresh(cx);
  assert.equal(notificationCount(), before + 4);
  assert.ok(!calls.some(call => call[0] === "exec"));
});

test("malformed, finished and non-Claude records are ignored; remote record IDs remain display-only", async () => {
  const { Agents, cx, terminals, agents, calls } = await harness();
  const view = new Agents();
  view.init({}, cx);
  for (const records of [null, "invalid", [], [{ app: "claude-code", state: "working" }], 42]) {
    terminals[0].records = records;
    assert.ok(!nodes(view.render(cx)).some(node => node.attributes.id?.[0] === "fold-t1"));
  }
  const unsafeId = 'id#x/../../file; $(command)';
  terminals[0].address = agents[0].address = "remote/t1";
  terminals[0].records = JSON.parse('{"__proto__":{"app":"claude-code","state":"unknown"}}');
  Object.assign(terminals[0].records, {
    nullReport: null, array: [], string: "working", number: 42,
    missingApp: { state: "working" }, other: { app: "other", state: "working" },
    unknown: { app: "claude-code", state: "unknown" },
    malformed: { app: "claude-code", state: {} },
    done: { app: "claude-code", state: "done" },
    [unsafeId]: { app: "claude-code", state: "error", title: "$(do not execute)" },
  });
  const tree = view.render(cx);
  const rows = nodes(tree).filter(node => node.attributes.id?.[0]?.startsWith("sub-record-"));
  assert.equal(rows.length, 1);
  assert.ok(labels(rows[0]).includes("Attend ton aide"));
  recordRow(tree, "remote/t1", unsafeId).attributes.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["run", "pane.focus", { terminal: "remote/t1" }]);
  assert.ok(!calls.some(call => call[0] === "exec"));
  terminals[0].state = "exited";
  assert.ok(!nodes(view.render(cx)).some(node => node.attributes.id?.[0]?.startsWith("sub-record-")));
});

test("the narrow sidebar rolls up subagent activity without drawing child rows", async () => {
  const { Agents, cx, terminals, setSidebarWidth } = await harness();
  terminals[0].records = { task: { app: "claude-code", state: "working" } };
  setSidebarWidth(44);
  const view = new Agents();
  view.init({}, cx);
  const tree = view.render(cx);
  assert.ok(!nodes(tree).some(node => node.attributes.id?.[0]?.startsWith("sub-")));
  assert.ok(nodes(find(tree, "ag-t1")).some(node => node.attributes.tooltip?.[0] === "Quête en cours"));
});

test("terminal children keep their focus and peek actions alongside Claude records", async () => {
  const { Agents, cx, terminals, calls } = await harness();
  terminals[1].parent = "t1";
  terminals[1].records = { task: { app: "claude-code", state: "working" } };
  terminals.push({ address: "t3", parent: "t1", state: "live", status: "working", name: "Terminal child" });
  const view = new Agents();
  view.init({}, cx);
  const tree = view.render(cx);
  assert.ok(!nodes(tree).some(node => node.attributes.id?.[0] === "ag-t2"));
  find(tree, "sub-t2").attributes.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["run", "pane.focus", { terminal: "t2" }]);
  find(tree, "sub-t3").attributes.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["run", "terminal.peek", { terminal: "t3" }]);
  recordRow(tree, "t2", "task").attributes.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["run", "pane.focus", { terminal: "t2" }]);
  // Bad terminal ancestry must not cause unbounded recursion.
  terminals[0].parent = "t2";
  assert.doesNotThrow(() => view.render(cx));
});

test("only the agent sidebar uses PMD portraits and falls back to the existing sprite", async () => {
  const state = await harness();
  const { Agents, cx, unavailablePortraits } = state;
  const view = new Agents();
  view.init({}, cx);
  unavailablePortraits.add(150);
  const tree = view.render(cx);
  assert.equal(find(tree, "sprite-t1").path, "data/oaklabs-companions/portraits/151.png");
  assert.equal(find(tree, "sprite-t2").path, "sprites/150.gif");
  assert.equal(find(tree, "sprite-t1").attributes.size[0], 40);
  const tabs = new state.Tabs();
  tabs.init();
  assert.ok(!nodes(tabs.render(cx)).some(node => node.path?.includes("/portraits/")));
});

test("the sidebar settings entry opens app settings and its switch selects agent sprites", async () => {
  const state = await harness();
  const { Agents, Companions, Brand, cx, shared, calls, portraitRequests } = state;
  state.setProps({ footer: true });
  const footer = new Brand().render();
  const entry = find(footer, "oaklabs-settings");
  assert.deepEqual(labels(footer).slice(-4), ["Boîte PC", "Réglages", "Paramètres Mewltiplex", "Ajouter une machine"]);
  assert.equal(nodes(entry).find(node => node.kind === "svg")?.path, "mods/oaklabs-brand/pokeball.svg");
  entry.attributes.on_click[0]();
  assert.equal(calls.at(-1)[0], "open");
  assert.equal(calls.at(-1)[1].mod, "oaklabs-companions");
  assert.equal(calls.at(-1)[1].props.appSettings, true);

  state.setProps({ appSettings: true, overlay: "settings-overlay" });
  const settings = new Companions();
  settings.init({}, cx);
  assert.ok(labels(settings.render(cx)).includes("Portraits Pokémon Mystery Dungeon"));
  find(settings.render(cx), "oaklabs-agent-icons-toggle").attributes.on_click[0](null, cx);
  assert.equal(shared.get("oaklabs.companions.agentIcons"), "sprites");
  assert.ok(labels(settings.render(cx)).includes("Sprites animés"));

  state.setProps({ sidebar: true });
  const view = new Agents();
  view.init({}, cx);
  const tree = view.render(cx);
  assert.equal(find(tree, "sprite-t1").path, "sprites/151.gif");
  assert.equal(find(tree, "sprite-t1").attributes.size[0], 32);
  assert.deepEqual(portraitRequests, []);

  state.setProps({ appSettings: true, overlay: "settings-overlay" });
  settings.render(cx).attributes.on_key_down[0]({ key: "space" }, cx);
  assert.equal(shared.get("oaklabs.companions.agentIcons"), "portraits");
  assert.equal(find(view.render(cx), "sprite-t1").path, "data/oaklabs-companions/portraits/151.png");
  find(settings.render(cx), "oaklabs-settings-close").attributes.on_click[0]();
  assert.deepEqual(calls.at(-1), ["close", "settings-overlay"]);
});

test("the quota button toggles the right panel below the header without a close button and each quota expires independently", async () => {
  const now = Date.now();
  const state = await harness({
    claude: { observedAt: now, session: { used: 0, resetMs: now + 3600000 }, week: null },
    codex: { observedAt: now - 3600000, saved: true, session: { used: 99, resetMs: now - 1000 }, week: { used: 14, resetMs: now + 86400000 } },
  });
  const { Tabs, Usage, cx, calls, spawned } = state;
  state.setPanelLayout();
  const tabs = new Tabs();
  tabs.init();
  const row = tabs.render(cx);
  const plus = row.content.indexOf(find(row, "tab-new"));
  assert.equal(row.content[plus + 1], find(row, "usage"));
  find(row, "usage").attributes.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.slice(-2))), [
    ["run", "layout.select", { stack: "panel-body", child: "usage-panel" }],
    ["run", "layout.show", { id: "panel" }],
  ]);
  find(tabs.render(cx), "usage").attributes.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["run", "layout.hide", { id: "panel" }]);
  find(tabs.render(cx), "usage").attributes.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ["run", "layout.show", { id: "panel" }]);
  const panel = new Usage();
  state.setProps({ overlay: "my-usage" });
  panel.init(null, cx);
  await Promise.all(spawned);
  const tree = panel.render(cx);
  const text = labels(tree).join("\n");
  assert.match(text, /Claude Code[\s\S]*0 %[\s\S]*Reset dans 1 h 00 min/);
  assert.match(text, /Codex[\s\S]*Relevé expiré[\s\S]*Semaine · 14 %[\s\S]*Relevé local/);
  assert.doesNotMatch(text, /99 %/);
  assert.equal(nodes(tree).some(node => node.attributes.id?.[0] === "close-usage"), false);
});

test("notifications resolve the exact agent and keep their original action", async () => {
  const harnessState = await harness();
  const { Toast, cx, calls } = harnessState;
  for (const [terminal, pokemon, status, hint] of [
    ["t1", 151, "done", "Nouveauté · tour terminé"],
    ["t2", 150, "blocked", "Besoin de toi"],
  ]) {
    harnessState.setAgentStatus(terminal, status);
    harnessState.setProps({ title: "Claude Code finished", overlay: "alert", action: { name: "agent.focus", args: { terminal } } });
    const tree = new Toast().render(cx);
    const image = nodes(tree).find(node => node.kind === "image");
    assert.equal(image.path, `sprites/${pokemon}.gif`);
    assert.equal(image.attributes.size[0], 48);
    assert.equal(find(tree, "toast-agent-status").content[0].attributes.tooltip[0], hint);
    find(tree, "mewltiplex-toast").attributes.on_click[0]();
    assert.equal(calls.at(-2)[1], "agent.focus");
    assert.equal(calls.at(-2)[2].terminal, terminal);
    assert.deepEqual(calls.at(-1), ["close", "alert"]);
  }
  harnessState.setProps({ title: "Machine", body: "vps needs login; run hc machine login vps", overlay: "login" });
  const login = new Toast().render(cx);
  find(login, "toast-login-copy").attributes.on_click[0](null, cx);
  assert.deepEqual(calls.at(-1), ["clipboard", "hc machine login vps"]);
});
