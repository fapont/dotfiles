// node --test: the board's buttons and answers, against a fake `herdr` and fake UI modules. No process is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const herdr = ["agents", "terminals", "spaces", "panes", "exec", "home", "run", "shared", "setShared", "notify", "readTextFile", "writeTextFile", "theme", "settings", "focused", "layout"];
// An element whose every method gives it back, keeping what a click runs and what it holds.
const EL = `const el = () => new Proxy({ held: [] }, { get: (o, k, me) => (k === "held" || k === "click" ? o[k] : (...a) => {
  if (k === "on_click") o.click = a[0];
  if (k === "child") o.held.push(a[0]);
  if (k === "children") o.held.push(...a[0]);
  if (k === "when" && a[0]) a[1](me);
  return me;
}) });`;
const STUBS = { herdr: herdr.map((n) => `export const ${n} = (...a) => globalThis.herdrWorld.${n}?.(...a);`).join("\n"),
  "gpui-kit": `${EL} export const div = el;`, "gpui-base": `${EL} export const h_flex = el, v_flex = el, InputState = { new: () => { const i = { text: "", value: () => i.text, set_value: (v) => (i.text = v), on: (e, f) => (i[e] = f) }; return i; } },
    Input = { new: () => el() }, TextView = 0, Popup = 0;` };
registerHooks({
  resolve: (s, context, next) => (s in STUBS ? { url: `stub:${s}`, shortCircuit: true } : next(s, context)),
  load: (url, context, next) => (url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context)),
});
globalThis.herdrWorld = { home: () => "/home/u" }; // read as data.js loads
const { pages } = await import("./pages.js");
const { settleRepos } = await import("./data.js");
const { panel } = await import("./panel.js");

const ok = (v = "") => ({ code: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" });

// `task` as astern has it; `refused`: what astern answers to `show`.
function world(task, { showFails = false } = {}) {
  const w = { store: { "hub.bin": { astern: "astern" } }, calls: [], defined: 0 };
  Object.assign(w, { home: () => "/home/u", shared: (k) => w.store[k], setShared: (k, v) => (w.store[k] = v), theme: () => ({}), settings: () => ({}) });
  w.exec = async (cmd, args) => {
    if (cmd === "zsh" && args[1].includes("astern define")) w.defined++;
    if (cmd === "ls") return ok("kube/\nweb/\n");
    if (cmd !== "astern") return ok();
    if (args[0] === "show") return showFails ? { code: 5, stdout: "", stderr: "daemon unreachable" } : ok(task);
    if (args[0] === "list") return ok([task]);
    if (args[0] === "decisions") return ok([]);
    w.calls.push(args);
    for (const a of args) {
      if (a.startsWith("--repo=")) task.repos.push(a.slice(7));
      if (a.startsWith("--remove-repo=")) task.repos = task.repos.filter((r) => r !== a.slice(14));
    }
    return ok();
  };
  globalThis.herdrWorld = w;
  return w;
}

test("define: a task that has a brief, or whose brief cannot be read, takes a second click", async () => {
  for (const [why, brief, o, first] of [["no brief", "", {}, 1], ["a brief", "Mine", {}, 0], ["unknown", "", { showFails: true }, 0]]) {
    // Given
    const w = world({ id: "t-1", title: "x", status: "captured", repos: [], links: [], brief }, o);
    const view = Object.create(pages);
    const work = [];
    const cx = { stop_propagation() {}, notify() {}, spawn: (f) => work.push(f(cx)) };
    const click = async () => { view.defineButton({ id: "t-1" }, "Define").click(null, cx); await Promise.all(work); };
    const settled = () => new Promise((r) => setTimeout(r, 5));
    // When
    await click();
    await settled();
    const seen = [w.defined, view.defineButton({ id: "t-1" }, "Define").held[0]];
    if (!first) await click();
    await settled();
    // Then
    assert.deepEqual([...seen, w.defined], [first, first ? "Define" : "Replace the brief?", 1], why);
  }
});

test("repo: owner/name from a definition is corrected, and asked at once when it leaves none", async () => {
  for (const [repos, left, asks] of [[["cli/cli"], [], 1], [["doctolib/kube"], ["kube"], 0], [["web", "cli/cli"], ["web"], 0]]) {
    // Given
    const task = { id: "t-1", title: "x", status: "captured", definition: { state: "done" }, repos, links: [] };
    const w = world(task);
    w.store["hub.data"] = { astern: true, old: false, decisions: [], closed: [], tasksAt: 0,
      tasks: [{ id: "t-1", title: "x", status: "captured", definition: "done", repos: [...repos], refs: [] }] };
    // When
    await settleRepos();
    // Then
    assert.deepEqual([task.repos, w.calls.filter((a) => a[0] === "ask").length], [left, asks], String(repos));
  }
});

test("lessons' row: says what is left out; a typed lesson comes ticked, ticks stay, a refused one stays in the field", async () => {
  // Given
  const w = world({ id: "t-1", title: "x", status: "concluded", repos: [], links: [] });
  const decisions = [{ id: "d-1", task: "t-1", key: "keep", state: "open", options: ["a", "b"], multi: true, question: "?" }];
  Object.assign(w, { agents: () => [], terminals: () => [], spaces: () => [], panes: () => [] });
  w.store["hub.data"] = { tasks: [], decisions, mine: [], lessons: { "t-1": 5 } };
  const exec = w.exec;
  w.exec = async (cmd, args) => {
    if (cmd !== "astern") return exec(cmd, args);
    if (args[0] === "learn") return args.at(-1) === "long" ? { code: 2, stdout: "", stderr: "too long" } : ok({ lesson: { text: args.at(-1) } });
    if (args[0] === "lessons") return ok([{ text: "a" }]);
    if (args[0] === "decisions") return ok(decisions);
    return ok([]);
  };
  const view = Object.create(pages);
  view.initPages();
  const cx = { stop_propagation() {}, notify() {}, spawn() {} };
  const all = (e) => (typeof e === "string" ? [e] : [e, ...(e?.held ?? []).flatMap(all)]);
  const shows = () => all(view.renderQueue(cx)).filter((x) => typeof x === "string");
  const submit = async (text) => { view.lessonInput.set_value(text); view.lessonInput.submit(null, cx); await new Promise((r) => setTimeout(r, 10)); };
  assert.ok(shows().includes("3 more lessons left out"));
  view.qOpen = "keep-t-1";
  view.picks["keep-t-1"] = new Set(["b"]);
  // When
  await submit("long");
  const refused = view.lessonInput.value();
  await submit("mine");
  // Then
  assert.deepEqual([refused, view.lessonInput.value(), [...view.picks["keep-t-1"]]], ["long", "", ["b", "mine"]]);
});

test("cards: Start and Drop run astern, not the hub session; Drop takes a second click and the typed reason", async () => {
  // Given
  const task = { id: "t-1", title: "x", status: "ready", repos: [], links: [], brief: "b" };
  const w = world(task);
  Object.assign(w, { agents: () => [], terminals: () => [], spaces: () => [], panes: () => [], readTextFile: async () => "## When done\nx" });
  w.store["hub.data"] = { tasks: [{ id: "t-1", title: "x", status: "ready", repos: [], refs: [] }], done: [], mine: [], merged: [] };
  const exec = w.exec;
  const spaces = [];
  w.exec = async (cmd, args) => {
    if (cmd === "herdr-app") return spaces.push(args), ok({ space: "sp1" });
    return exec(cmd, args);
  };
  const view = Object.create(pages);
  view.initPages();
  const work = [];
  const cx = { stop_propagation() {}, notify() {}, spawn: (f) => work.push(f(cx)) };
  const find = (e, label) => (e?.click && e.held?.includes(label) ? e : (e?.held ?? []).map((c) => find(c, label)).find(Boolean));
  const click = (label) => find(view.renderTasks(), label).click(null, cx);
  // When
  click("Drop");
  view.reasonInput.set_value("not needed");
  const armed = w.calls.length;
  click("Confirm drop");
  await new Promise((r) => setTimeout(r, 20));
  const dropped = w.calls.filter((a) => a[0] === "move");
  w.calls.length = 0;
  click("Start");
  await Promise.all(work);
  // Then
  assert.deepEqual([armed, dropped], [0, [["move", "t-1", "dropped", "--reason=not needed"]]]);
  assert.equal(spaces[0][1], "space.new");
  assert.ok(w.calls.some((a) => a[0] === "move" && a[2] === "in_progress"));
});

test("activity: draws a line per actor over the list, from `astern timeline`; an older astern is one plain line", async () => {
  // Given
  const w = world({ id: "t-1", title: "x", status: "in_progress", repos: [], links: [] });
  w.focused = () => ({ space: "sp1" });
  w.store["hub.data"] = { tasks: [{ id: "t-1", title: "x", herdr: "sp1" }] };
  const entries = [{ at: 1, ended_at: 60_001, actor: "agent", kind: "turn", data: { session: "s", output_tokens: 5 } },
    { at: 70_000, actor: "github", kind: "pull_request", data: { url: "https://github.com/o/k/pull/7", step: "opened" } }];
  const exec = w.exec;
  let timeline = ok(entries);
  w.exec = async (cmd, args) => (args[0] === "timeline" ? timeline : exec(cmd, args));
  const view = Object.create(panel);
  const work = [];
  const cx = { notify() {}, spawn: (f) => work.push(f(cx)) };
  const all = (e) => (typeof e === "string" ? [e] : [e, ...(e?.held ?? []).flatMap(all)]);
  const shows = () => view.activityList().flatMap(all).filter((x) => typeof x === "string");
  // When
  view.loadActivity(cx, true);
  await Promise.all(work);
  const read = shows();
  timeline = { code: 2, stdout: "", stderr: "unrecognized subcommand 'timeline'" };
  view.loadActivity(cx, true);
  await Promise.all(work);
  // Then
  for (const text of ["Me", "Agent", "Routines", "GitHub", "○", "Turn", "5 out", "PR opened", "k#7"]) assert.ok(read.includes(text), text);
  assert.deepEqual(shows(), ["The activity needs astern 0.0.11."]);
});
