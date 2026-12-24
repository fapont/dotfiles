// node --test: the board's own sessions (terminals with no space), against a fake `herdr`; a session's script runs for
// real with stub commands. No program of the app is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";

const herdr = ["agents", "terminals", "spaces", "panes", "exec", "home", "run", "shared", "setShared", "notify", "readTextFile", "writeTextFile",
  "theme", "settings", "focused", "setBadge", "props", "checking", "window", "nextCommand", "layout", "hc"];
const EL = `const el = () => new Proxy({ held: [] }, { get: (o, k, me) => (k === "held" || k === "click" ? o[k] : (...a) => {
  if (k === "on_click") o.click = a[0];
  if (k === "child") o.held.push(a[0]);
  if (k === "children") o.held.push(...a[0]);
  if (k === "when" && a[0]) a[1](me);
  return me;
}) });`;
const STUBS = { herdr: herdr.map((n) => `export const ${n} = (...a) => globalThis.herdrWorld.${n}?.(...a);`).join("\n"),
  "gpui-kit": `${EL} export class View {} export const div = el;`, "gpui-base": `${EL} export const h_flex = el, v_flex = el, InputState = { new: () => ({ value: () => "", set_value() {}, on() {} }) },
    Input = { new: () => el() }, TextView = { markdown: () => el() }, Popup = { new: () => el() };` };
registerHooks({
  resolve: (s, context, next) => (s in STUBS ? { url: `stub:${s}`, shortCircuit: true } : next(s, context)),
  load: (url, context, next) => (url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context)),
});
globalThis.herdrWorld = { home: () => "/home/u" }; // read as data.js loads
const hub = await import("./data.js");
const { pages } = await import("./pages.js");
const { counts, side } = await import("./side.js");
const { default: Hub } = await import("./main.js");
const { sessionAgent, sessionArgv, queueOf, lessonsPrompt } = await import("./logic.js");

const ok = (v = "") => ({ code: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" });
const tick = () => new Promise((r) => setTimeout(r, 10));

// herdr-core as `hc` shows it: `run` adds a live terminal, `kill` finishes it, `rm` removes it.
function world(terminals = []) {
  const w = { store: {}, terms: terminals, calls: [], ran: [], notes: [], exec: null, listed: true };
  Object.assign(w, { home: () => "/home/u", shared: (k) => w.store[k], setShared: (k, v) => (w.store[k] = v), theme: () => ({}),
    agents: () => [], spaces: () => [], panes: () => [], terminals: () => (w.listed ? w.terms : []), focused: () => ({ terminal: "t1" }),
    notify: (n) => w.notes.push(n.title), run: (command, args) => w.ran.push([command, args?.terminal ?? args?.child]) });
  let next = 9;
  w.exec = async (cmd, args) => {
    w.calls.push([cmd, ...args]);
    const [a, b] = args;
    if (cmd === "yq") return ok(w.startClaude ?? "");
    if (cmd !== "hc") return ok();
    if (a === "ls") return ok({ terminals: w.terms });
    if (a === "run") {
      const labels = Object.fromEntries(args.flatMap((x, i) => (args[i - 1] === "--label" ? [x.split("=")] : [])));
      w.terms.push({ address: `t${++next}`, state: "live", labels });
      return ok({ address: `t${next}` });
    }
    const t = w.terms.find((x) => x.address === b);
    if (a === "kill") t.state = "finished";
    if (a === "rm") w.terms = w.terms.filter((x) => x !== t);
    return ok();
  };
  globalThis.herdrWorld = w;
  return w;
}
const runs = (w) => w.calls.filter((c) => c[0] === "hc" && c[1] === "run");
const term = (address, labels, more) => ({ address, state: "live", labels: { "hub.session": "triage", ...labels }, ...more });
const texts = (e) => (typeof e === "string" ? [e] : [e, ...(e?.held ?? []).flatMap(texts)]);
const find = (e, label) => (e?.click && e.held?.includes(label) ? e : (e?.held ?? []).map((c) => find(c, label)).find(Boolean));
const cx = { stop_propagation() {}, notify() {}, spawn: (f) => f(cx) };

test("session: a terminal reads as an agent; any other, or a finished one, does not", () => {
  const read = (more, labels, dismissed) => sessionAgent(term("t2", labels, more), dismissed);
  assert.equal(sessionAgent({ address: "t2", labels: { "hub.routine": "x" } }), null);
  assert.equal(sessionAgent({ address: "t2" }), null);
  assert.equal(read({ state: "finished" }), null);
  assert.deepEqual(["working", "blocked", "error", "idle", "done"].map((state) => read({ report: { state } }).status), ["working", "blocked", "blocked", "idle", "done"]);
  // What the app may not give: said, not guessed.
  assert.equal(read({}).status, "unknown");
  assert.deepEqual([read({}, { "hub.handoff": "5" }).status, read({}, { "hub.handoff": "5" }).since], ["done", 5000]);
  assert.equal(read({ status: { state: "working" } }).status, "working");
  const spec = read({}, { "hub.session": "spec", "hub.task": "t-7" });
  assert.deepEqual([spec.title, spec.space_name, spec.task], ["Spec t-7", "Spec t-7", "t-7"]);
  // A finished turn once dismissed is idle; the next turn counts again.
  const done = read({}, { "hub.handoff": "5" });
  assert.equal(read({}, { "hub.handoff": "5" }, { t2: done.seq }).status, "idle");
  assert.equal(read({}, { "hub.handoff": "6" }, { t2: done.seq }).status, "done");
});

test("queue and counters: a session's question, permission and finished turn wait like any agent's", () => {
  // Given
  const w = world([term("t2", { "hub.ask": "❓ which?", "hub.handoff": "1" }, { report: { state: "done" } }),
    term("t3", {}, { report: { state: "blocked", msg: "Bash" } }),
    term("t4", { "hub.ask": "✓ finished", "hub.handoff": "2" }, { report: { state: "idle" } }),
    term("t5", { "hub.ask": "❓ old", "hub.handoff": "1" }, { report: { state: "working" } })]);
  w.store["hub.data"] = { tasks: [], mine: [], decisions: [] };
  // Then
  assert.deepEqual(hub.queue().map((x) => [x.kind, x.agent.address]), [["blocked", "t3"], ["ask", "t2"], ["done", "t4"]]);
  assert.deepEqual(hub.needs().map((a) => a.address), ["t3", "t2"]);
  assert.deepEqual([counts().needs, counts().queue, counts().working, counts().done], [2, 3, 1, 2]);
  // Dismissed, it leaves like any agent.
  hub.dismiss(hub.queue()[0].agent);
  assert.deepEqual([counts().needs, counts().queue], [1, 2]);
  assert.equal(queueOf([], () => {}).length, 0);
});

test("queue: an agent's open question stands for its ask and done rows, counted once and reached by ⌘J", () => {
  // Given: t2 and t4 asked through astern; t2 is also blocked-free and asking, t4 finished, t3 stuck
  const session = (id, more) => ({ "claude.session": id, "hub.handoff": "1", ...more });
  const w = world([term("t2", session("a", { "hub.ask": "❓ which?" }), { report: { state: "done" } }),
    term("t3", session("b", { "hub.ask": "⛔ no access" }), { report: { state: "done" } }),
    term("t4", session("c", { "hub.ask": "✓ finished" }), { report: { state: "done" } })]);
  const decision = (id, author) => ({ id, task: "t-1", task_title: "x", state: "open", author: `claude:${author}`, asked_at: 1 });
  w.store["hub.data"] = { tasks: [], mine: [], decisions: [decision("d-1", "a"), decision("d-2", "b"), decision("d-3", "c")] };
  // Then
  assert.deepEqual(hub.queue().map((x) => [x.kind, x.agent?.address ?? x.asker.address]), [["stuck", "t3"], ["decision", "t2"], ["decision", "t3"], ["decision", "t4"]]);
  assert.deepEqual([counts().needs, counts().queue], [4, 4]);
  const walked = [];
  w.run = (command, args) => command === "terminal.peek" && walked.push(args.terminal);
  for (let i = 0; i < 4; i++) {
    new Hub().command("next");
    w.focused = () => ({ terminal: "t1" });
  }
  assert.deepEqual(walked, ["t3", "t2", "t4", "t3"]);
});

test("session: one made a tab is in a space, so counted once and focused there", () => {
  const w = world([term("t2", {}, { report: { state: "blocked" } })]);
  w.agents = () => [{ address: "t2", status: "blocked", seq: 1, app: "claude-code" }];
  assert.equal(hub.queue().length, 1);
  hub.focusAgent("t2");
  assert.equal(w.ran.at(-1)[0], "agent.focus");
});

test("open: a session is peeked at, never focused; a finished turn is then seen, a question stays", () => {
  // Given
  const w = world([term("t2", { "hub.ask": "✓ finished", "hub.handoff": "1" }), term("t3", { "hub.ask": "❓ which?", "hub.handoff": "1" })]);
  w.store["hub.data"] = { tasks: [], mine: [], decisions: [] };
  // When
  hub.focusAgent("t2");
  hub.focusAgent("t3");
  // Then
  assert.deepEqual(w.ran.filter(([c]) => c !== "layout.select"), [["terminal.peek", "t2"], ["terminal.peek", "t3"]]);
  assert.deepEqual(hub.queue().map((x) => x.agent.address), ["t3"]);
});

test("⌘J: walks on past a peeked session, though the focus stayed on the tab under it", () => {
  const w = world([term("t2", { "hub.ask": "❓ a", "hub.handoff": "1" }), term("t3", { "hub.ask": "❓ b", "hub.handoff": "2" })]);
  w.store["hub.data"] = { tasks: [], mine: [], decisions: [] };
  const view = new Hub();
  view.command("next");
  view.command("next");
  view.command("next");
  assert.deepEqual(w.ran.filter(([c]) => c === "terminal.peek").map(([, t]) => t), ["t2", "t3", "t2"]);
});

test("triage and spec: a session each with no space, one however many clicks, then only peeked at", async () => {
  // Given: a terminals() that does not list a new terminal yet
  const w = world();
  w.listed = false;
  // When: two quick clicks, then a third before the app lists it, which it does while they wait
  const exec = w.exec;
  let waits = 0;
  w.exec = (cmd, args) => {
    if (cmd !== "sleep") return exec(cmd, args);
    assert.ok(!w.ran.some(([c]) => c === "terminal.peek"), "peeked at before it is listed");
    if (++waits === 4) w.listed = true;
    return tick().then(ok);
  };
  const clicks = [hub.openSession("triage", "", "/hub triage"), hub.openSession("triage", "", "/hub triage")];
  await tick();
  await Promise.all([...clicks, hub.openSession("triage", "", "/hub triage")]);
  await hub.openSession("triage", "", "/hub triage");
  await hub.openSession("spec", "t-1", "Spec t-1 with the hub skill");
  await hub.openSession("spec", "t-2", "Spec t-2 with the hub skill");
  await hub.openSession("spec", "t-1", "Spec t-1 with the hub skill");
  // Then
  const flags = runs(w)[0].slice(1, runs(w)[0].indexOf("--"));
  assert.deepEqual(flags, ["run", "--bg", "--no-parent", "--no-notify", "--json", "--label", "hub.session=triage", "--cwd", "/home/u/.hub/work"]);
  assert.ok(w.calls.findIndex((c) => c.join(" ") === "mkdir -p /home/u/.hub/work") < w.calls.indexOf(runs(w)[0]));
  assert.deepEqual(runs(w)[1].filter((x) => x.startsWith("hub.")), ["hub.session=spec", "hub.task=t-1"]);
  assert.equal(runs(w).length, 3);
  assert.deepEqual(runs(w).map((r) => r.slice(r.indexOf("--") + 1)), [["", "/hub triage"], ["t-1", "Spec t-1 with the hub skill"], ["t-2", "Spec t-2 with the hub skill"]]
    .map(([id, p]) => sessionArgv(id, "", p)));
  assert.deepEqual(w.ran.filter(([c]) => c === "terminal.peek").map(([, t]) => t), ["t10", "t10", "t10", "t11", "t12", "t11"]);
  assert.ok(!w.calls.some((c) => c[1] === "send") && !w.ran.some(([c]) => c === "space.new" || c === "agent.focus"));
});

test("triage: a terminal the app never lists is said, not peeked at", async () => {
  const w = world();
  w.listed = false;
  await hub.openSession("triage", "", "/hub triage");
  assert.deepEqual([w.ran, w.notes], [[], ["hub: triage session started, not shown"]]);
});

test("hub session: a command starts it as its first prompt, then is typed into it", async () => {
  const w = world();
  w.startClaude = "claude --model opus";
  await hub.hub("/hub status");
  await hub.hub("/hub resume t-1");
  assert.deepEqual([runs(w).length, runs(w)[0].slice(-2)], [1, ["claude --model opus", "/hub status"]]);
  assert.deepEqual(w.calls.find((c) => c[1] === "send"), ["hc", "send", "t10", "/hub resume t-1"]);
  assert.ok(!w.ran.some(([c]) => c === "space.new"));
});

test("session: a start that fails is said, and the button works again", async () => {
  const w = world();
  const exec = w.exec;
  w.exec = async (cmd, args) => (args[0] === "run" ? { code: 1, stdout: "", stderr: "no core" } : exec(cmd, args));
  await hub.openSession("triage", "", "/hub triage");
  assert.deepEqual([w.notes, w.ran], [["hub: triage session not started"], []]);
  w.exec = exec;
  await hub.openSession("triage", "", "/hub triage");
  assert.equal(runs(w).length, 1);
});

test("board: live sessions are listed with Open and End (two clicks); a spec shows on its card", async () => {
  // Given
  const w = world([term("t2", { "hub.session": "spec", "hub.task": "t-1", "hub.ask": "❓ which?" })]);
  w.store["hub.data"] = { tasks: [{ id: "t-1", title: "x", status: "captured", repos: [], refs: [] }], done: [], mine: [], merged: [] };
  const view = Object.create(pages);
  view.initPages();
  const shown = () => texts(view.renderTasks()).filter((x) => typeof x === "string");
  assert.ok(["Sessions", "Spec t-1", "asks you", "spec session live", "Open", "End"].every((s) => shown().includes(s)), String(shown()));
  // When: the card's Spec opens the live one
  find(view.renderTasks(), "Spec").click(null, cx);
  await tick();
  assert.deepEqual([runs(w).length, w.ran.at(-1)], [0, ["terminal.peek", "t2"]]);
  find(view.renderTasks(), "End").click(null, cx);
  const armed = w.calls.length;
  find(view.renderTasks(), "Confirm end").click(null, cx);
  await tick();
  // Then
  assert.deepEqual(w.calls.slice(armed), [["hc", "kill", "t2"], ["hc", "rm", "t2"], ["rm", "-f", "/home/u/.hub/handoffs/t2.md"]]);
  assert.ok(!shown().includes("Sessions"));
});

test("queue page: a session's row can be opened and ended", () => {
  const w = world([term("t2", { "hub.ask": "❓ which?" })]);
  w.store["hub.data"] = { tasks: [], mine: [], decisions: [] };
  const view = Object.create(pages);
  view.initPages();
  const page = view.renderQueue(cx);
  find(page, "Open").click(null, cx);
  assert.deepEqual(w.ran.at(-1), ["terminal.peek", "t2"]);
  assert.ok(find(page, "End"));
});

test("cleanup: only the finished sessions of the board go, with their handoffs", async () => {
  const w = world([term("t2", {}, { state: "finished" }), term("t3"), { address: "t4", state: "finished", labels: { "hub.routine": "r" } }]);
  await hub.cleanSessions();
  assert.deepEqual(w.calls.slice(1), [["hc", "rm", "t2"], ["rm", "-f", "/home/u/.hub/handoffs/t2.md"]]);
});

// Runs a session's script through a login zsh, `claude` and `astern` stubbed.
function start(args) {
  const home = fs.mkdtempSync(`${tmpdir()}/hub-session-test-`);
  try {
    fs.writeFileSync(`${home}/.zshrc`, `path=()\nclaude() { print -rn -- "\${(j:|:)@}" >$HOME/claude }\nastern() { print -rn -- "\${(j:|:)@}" >$HOME/astern }`);
    const r = spawnSync("zsh", args, { encoding: "utf8", cwd: home, env: { HOME: home, ZDOTDIR: home, PATH: process.env.PATH } });
    const read = (f) => (fs.existsSync(`${home}/${f}`) ? fs.readFileSync(`${home}/${f}`, "utf8") : null);
    return { code: r.status, claude: read("claude"), astern: read("astern"), err: r.stderr };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("a session with no task runs the agent itself, a prompt starting with / or - arriving as a prompt", () => {
  for (const [prompt, got] of [["/hub triage", "/hub triage"], ["--help; $(exit 3)", "\n--help; $(exit 3)"]]) {
    const r = start(sessionArgv("", "", prompt).slice(1));
    assert.deepEqual([r.code, r.claude, r.astern], [0, got, null], r.err);
  }
});

test("Explain: a session of its own per closed task, peeked at, outside astern exec so that the task gets nothing", async () => {
  // Given
  const w = world();
  // When
  await hub.openSession("lessons", "t-1", lessonsPrompt("t-1"));
  await hub.openSession("lessons", "t-1", lessonsPrompt("t-1"));
  // Then
  assert.equal(runs(w).length, 1);
  const [run] = runs(w);
  assert.ok(run.includes("hub.session=lessons") && run.includes("hub.task=t-1"));
  assert.deepEqual(run.slice(-3), ["", "", lessonsPrompt("t-1")]);
  assert.equal(sessionAgent(w.terms[0]).title, "Lessons t-1");
});

test("lessons' row: Explain without unfolding it; unfolded, the task's last report", async () => {
  // Given
  const w = world();
  const decision = (more) => ({ id: "d-1", task: "t-1", task_title: "x", key: "keep", state: "open", options: ["a"], multi: true, question: "?", asked_at: 1, ...more });
  const exec = w.exec;
  w.exec = async (cmd, args) => (cmd === "astern" && args[0] === "show" ? ok({ brief: "the brief", report: { text: "the report" } }) : exec(cmd, args));
  const view = Object.create(pages);
  view.initPages();
  const row = (decisions) => { w.store["hub.data"] = { tasks: [], mine: [], decisions }; return view.renderQueue(cx); };
  // Then
  assert.equal(find(row([decision({ key: "other" })]), "Explain"), undefined);
  find(row([decision()]), "Explain").click(null, cx);
  await tick();
  assert.ok(runs(w)[0]?.includes("hub.session=lessons"));
  texts(row([decision()])).find((e) => e.click && texts(e).includes("t-1 x")).click(null, cx);
  await tick();
  assert.equal(view.reports["t-1"], "the report");
  row([decision()]);
});

test("question card: it closes once the pointer left, also after one that went away under the pointer", () => {
  // Given: two agents that ask, and timers run by hand
  const ask = (a) => ({ "hub.ask": "❓ which?", "hub.session": undefined, a });
  const w = world([{ address: "t2", labels: ask() }, { address: "t3", labels: ask() }]);
  w.agents = () => ["t2", "t3"].map((address) => ({ address, status: "idle", seq: 1, space: "sp1" }));
  w.store["hub.data"] = { tasks: [], mine: [], decisions: [] };
  const later = [];
  const cx = { notify() {}, timer: { after: (_ms, f) => later.push(f) } };
  const view = Object.assign(Object.create(side), { replyPool: [], replyFor: [] });
  const settle = () => { while (later.length) later.shift()(cx); view.renderSpaces(); return view.needOpen ?? null; };
  // From the row to its card, then out
  view.hoverNeed("row", "t2", true, cx);
  view.hoverNeed("card", "t2", true, cx);
  view.hoverNeed("row", "t2", false, cx);
  assert.equal(settle(), "t2");
  view.hoverNeed("card", "t2", false, cx);
  assert.equal(settle(), null);
  // To the next row, whose entry may come before the exit from the first
  view.hoverNeed("row", "t2", true, cx);
  view.hoverNeed("row", "t3", true, cx);
  view.hoverNeed("row", "t2", false, cx);
  assert.equal(settle(), "t3");
  view.hoverNeed("row", "t3", false, cx);
  assert.equal(settle(), null);
  // Answered on the card: it goes at once with no hover-out, and the next card still closes
  view.hoverNeed("card", "t2", true, cx);
  w.terms[0].labels["hub.ask"] = "";
  assert.equal(settle(), null);
  view.hoverNeed("row", "t3", true, cx);
  assert.equal(settle(), "t3");
  view.hoverNeed("row", "t3", false, cx);
  assert.equal(settle(), null);
});
