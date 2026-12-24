// node --test: main.js against fake `herdr` and UI modules. No process is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const herdr = ["agents", "terminals", "spaces", "panes", "exec", "home", "run", "shared", "setShared", "notify", "readTextFile", "writeTextFile",
  "setBadge", "props", "checking", "window", "nextCommand", "layout", "hc", "focused", "theme", "settings"];
const fake = (names) => names.map((n) => `export const ${n} = (...a) => globalThis.herdrWorld?.${n}?.(...a);`).join("\n");
const STUBS = { herdr: fake(herdr), "gpui-kit": "export class View {} export const div = () => {};",
  "gpui-base": "export const h_flex = 0, v_flex = 0, InputState = 0, Input = 0, TextView = 0, Popup = 0;" };
registerHooks({
  resolve: (s, context, next) => (s in STUBS ? { url: `stub:${s}`, shortCircuit: true } : next(s, context)),
  load: (url, context, next) => (url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context)),
});

test("brief tab: the task's last report is read, only when there is one", async () => {
  // Given
  let shown = { brief: "B", report: { text: "**Done**: it" } };
  const store = { "hub.data": { tasks: [{ id: "t-1", herdr: "sp1" }] }, "hub.bin": {} };
  globalThis.herdrWorld = { home: () => "/home/u", shared: (k) => store[k], setShared: (k, v) => (store[k] = v), focused: () => ({ space: "sp1" }),
    exec: async (cmd) => ({ code: 0, stdout: cmd === "zsh" ? "" : JSON.stringify(shown), stderr: "" }) };
  const { default: Hub } = await import("./main.js");
  const view = new Hub();
  const read = async () => {
    view.loadBrief({ spawn: (f) => f({ notify() {} }) }, true);
    await new Promise((r) => setImmediate(r));
    return view.docs.report;
  };
  view.docs = {};
  // Then
  assert.equal(await read(), "**Done**: it");
  shown = { brief: "B", report: null };
  assert.equal(await read(), undefined);
});

test("routines: a pull request's event carries its task to the run", async () => {
  // Given: one routine on ci-failed, a PR that was green, a task on its branch
  const runs = [];
  const store = {};
  globalThis.herdrWorld = { home: () => "/home/u", shared: (k) => store[k], agents: () => [], panes: () => [],
    setShared: (k, v) => (store[k] = v),
    exec: async (cmd, args) => (cmd === "hc" && runs.push(args), { code: 0, stdout: "{}", stderr: "" }) };
  const pr = { url: "u", repo: "r", number: 1, branch: "feat/x", title: "y", ci: "FAILURE" };
  const prev = { mine: [{ ...pr, ci: "SUCCESS" }], merged: [], reviews: [] };
  globalThis.localStorage = { getItem: () => JSON.stringify(prev), setItem: () => {} };
  const { default: Hub } = await import("./main.js");
  // When
  new Hub().fire({ gh: true, mine: [pr], merged: [], reviews: [], done: [], routines: [{ name: "fix", when: "on ci-failed", run: "x" }],
    tasks: [{ id: "t-7", branch: "feat/x", updated_at: 1 }] });
  await new Promise((r) => setImmediate(r));
  // Then
  assert.ok(runs[0].includes("t-7"), String(runs[0]));
});

test("wake: a PR that broke is told to its agent as the board's, with why", async () => {
  // Given: t-8's agent, on a PR whose CI just turned red
  const calls = [];
  const agent = { address: "a1", space: "sp8", app: "claude-code", space_name: "t-8" };
  const d = { tasks: [{ id: "t-8", herdr: "sp8", branch: "feat/y", updated_at: 1 }], done: [] };
  const store = { "hub.data": d, "hub.bin": {} };
  globalThis.herdrWorld = { home: () => "/home/u", shared: (k) => store[k], setShared: (k, v) => (store[k] = v), agents: () => [agent],
    panes: () => [], terminals: () => [], notify: () => {},
    exec: async (cmd, args) => (calls.push([cmd, ...args]), { code: 0, stdout: "", stderr: "" }) };
  const pr = { url: "u", repo: "r", number: 1, branch: "feat/y", title: "y", ci: "FAILURE" };
  globalThis.localStorage = { getItem: () => JSON.stringify({ u: { ci: "SUCCESS" } }), setItem: () => {} };
  const { default: Hub } = await import("./main.js");
  // When
  new Hub().wake({ ...d, mine: [pr] });
  await new Promise((r) => setImmediate(r));
  // Then
  const record = calls.find((c) => c[0] === "zsh" && c[1] === "-fc");
  const { at: _, ...fact } = JSON.parse(record.at(-1));
  assert.deepEqual([record.at(-2), fact], ["t-8", { fact: "wake", session: null, by: "board", why: "CI red" }]);
});
