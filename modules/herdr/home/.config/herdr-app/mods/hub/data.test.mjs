// node --test: data.js against a fake `herdr` module. No process is started: `exec` is the fake below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const NAMES = ["agents", "terminals", "spaces", "panes", "exec", "home", "run", "shared", "setShared", "notify", "readTextFile", "writeTextFile", "focused"];
const STUB = NAMES.map((n) => `export const ${n} = (...a) => globalThis.herdrWorld.${n}(...a);`).join("\n");
registerHooks({
  resolve: (s, context, next) => (s === "herdr" ? { url: "stub:herdr", shortCircuit: true } : next(s, context)),
  load: (url, context, next) => (url === "stub:herdr" ? { format: "module", source: STUB, shortCircuit: true } : next(url, context)),
});
globalThis.herdrWorld = { home: () => "/home/u" }; // read as data.js loads
const hub = await import("./data.js");
const { closeQuestion, dropQuestion } = await import("./logic.js");

const LINK = "https://github.com/o/r/pull/9";
const ok = (v = "") => ({ code: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" });
const no = (stderr, code = 1) => ({ code, stdout: "", stderr });

// A world with one started task, t-1, holding ticket AB-1. Change its fields before the call under test.
function world() {
  const w = {
    task: { id: "t-1", title: "x", status: "in_progress", repos: [], links: [{ kind: "jira", value: "AB-1" }, { kind: "session", value: "herdr:sp1" }] },
    others: [], decisions: [], openPrs: [], linked: { state: "MERGED" }, ghDown: false, dirs: new Set(), mkdirError: null, moveRefused: false,
    treeLost: false, differs: false, lessons: [], lessonsExit: 0, askRefused: false, asks: [], runs: [], closed: [], notes: [], store: {},
  };
  w.shared = (k) => w.store[k];
  w.setShared = (k, v) => (w.store[k] = v);
  w.notify = (n) => w.notes.push(`${n.title} | ${n.body ?? ""}`);
  w.agents = () => [{ address: "t1", space: "sp1", app: "claude-code" }];
  w.terminals = () => [{ address: "t1", labels: { "claude.session": "0123abcd-0000-4000-8000-000000000000" } }];
  w.spaces = w.panes = () => [];
  w.home = () => "/home/u";
  w.run = () => {};
  w.exec = async (cmd, args) => {
    const [a, b] = args;
    if (cmd === "astern") {
      if (a === "show") return ok(w.task);
      if (a === "list") return ok([...(w.task.status === "concluded" ? [] : [w.task]), ...w.others]);
      if (a === "decisions") return ok(args.includes("--key") ? w.decisions.filter((d) => d.key === args[args.indexOf("--key") + 1]) : w.decisions);
      if (a === "move") {
        w.atMove = structuredClone(w.store["hub.followups"] ?? []);
        if (w.moveRefused) return no("refused", 3);
        w.task.status = "concluded";
        return ok();
      }
      if (a === "lessons") return w.lessonsExit ? no("lessons: nope", w.lessonsExit) : ok(w.lessons);
      if (a === "learn") {
        const text = args.at(-1);
        if (text.length > 200) return no("the text is too long", 2);
        const held = w.lessons.find((l) => l.text === text);
        if (!held) w.lessons.push({ text });
        return ok({ created: !held, lesson: { text } });
      }
      if (a === "withdraw") { w.decisions.find((d) => d.id === b).state = "withdrawn"; return ok(); }
      // As astern: asking under an open key gives back the open question.
      if (a === "ask") {
        if (args.includes("keep")) {
          if (w.askRefused) return no("daemon unreachable", 5);
          const options = args.filter((x) => x.startsWith("--option=")).map((x) => x.slice(9));
          const open = w.decisions.find((d) => d.key === "keep" && d.state === "open");
          if (open) return ok({ id: open.id, differs: String(open.options) !== String(options) });
          w.decisions.push({ id: `d-k${w.decisions.length}`, task: b, key: "keep", state: "open", options });
        }
        w.asks.push(args.slice(1));
        return ok({ id: "d-9", differs: w.differs });
      }
      return ok([]);
    }
    if (cmd === "zsh") return ok(Object.entries(w.store["hub.bin"]).map((b) => b.join("=")).join("\n"));
    if (cmd === "gh") return w.ghDown ? no("gh: bad gateway") : a === "api" ? ok({ data: { search: { nodes: w.openPrs } } }) : ok({ url: args[2], title: "y", headRefName: "z", ...w.linked });
    if (cmd === "hc" && a === "run") { w.runs.push(args); return ok("{}"); }
    if (cmd === "hc") return ok({ foreground: { cwd: "/w" } });
    if (cmd === "herdr-app") { w.closed.push(args); return ok(); }
    if (cmd === "mkdir") {
      if (a === "-p") return ok();
      if (w.mkdirError) return no(w.mkdirError);
      if (w.dirs.has(a)) return no("File exists");
      w.dirs.add(a);
      return ok();
    }
    if (cmd === "test") return w.dirs.has(b) ? ok() : no("");
    if (cmd === "ls") return ok([...w.dirs].map((d) => d.split("/").pop()).join("\n"));
    if (cmd === "git") return w.treeLost ? no("not a git repository", 128) : ok(b === "/w" && args.includes("rev-parse") ? "true" : "");
    return ok();
  };
  w.store["hub.bin"] = { astern: "astern", "herdr-app": "herdr-app" };
  globalThis.herdrWorld = w;
  return w;
}
const shown = (w) => ({ id: "t-1", title: "x", status: w.task.status, repos: w.task.repos, refs: [], jira: "AB-1", herdr: "sp1" });
const names = (w) => w.runs.map((a) => a[a.indexOf("--label") + 1]);
const answered = (key, o) => ({ id: "d-1", task: "t-1", key, state: "answered", question: closeQuestion("AB-1"), options: ["yes", "no"], multi: false, body: "",
  answer: ["yes"], answer_text: null, closed_by: "board", closed_at: 5, ...o });
// The mod reads its data as the rail would have left it.
const seed = (w) => w.setShared("hub.data", { astern: true, old: false, tasks: [], decisions: w.decisions, mine: [], merged: [] });

test("done: the follow-up is recorded before the move, the space closed, the ticket asked, the run started", async () => {
  // Given
  const w = world();
  seed(w);
  // When
  await hub.closeTask(shown(w));
  // Then
  assert.deepEqual(w.atMove.map((f) => [f.task, f.name]), [["t-1", "close"]]);
  assert.equal(w.closed.length, 1);
  assert.deepEqual(names(w), ["hub.run=close"]);
  assert.deepEqual(w.asks[0].slice(0, 2), ["t-1", closeQuestion("AB-1")]);
  assert.deepEqual(w.store["hub.unasked"], []);
});

test("done: a refused move leaves the space, the task and nothing to follow", async () => {
  // Given
  const w = world();
  w.moveRefused = true;
  seed(w);
  // When
  await hub.closeTask(shown(w));
  // Then
  assert.deepEqual([w.closed, w.runs, w.asks, hub.followups(), w.store["hub.unasked"]], [[], [], [], [], []]);
});

test("ticket: not asked while another task holds it, or a PR of its own or linked to it is open", async () => {
  for (const [why, given] of [
    ["shared", (w) => w.others.push({ id: "t-2", title: "o", status: "ready", links: [{ kind: "jira_linked", value: "AB-1" }] })],
    ["open PR", (w) => w.openPrs.push({ url: "u", title: "AB-1 fix", headRefName: "b" })],
    ["linked open PR", (w) => { w.task.links.push({ kind: "pr", value: LINK }); w.linked.state = "OPEN"; }],
    ["link that is no pull request", (w) => w.task.links.push({ kind: "pr", value: "https://evil.example/o/r/pull/1" })],
  ]) {
    // Given
    const w = world();
    given(w);
    seed(w);
    // When
    await hub.closeTask(shown(w));
    // Then
    assert.deepEqual(w.asks, [], why);
    assert.ok(w.notes.some((n) => /ticket left open/.test(n)), why);
  }
});

test("ticket: a merged linked PR does not hold it", async () => {
  // Given
  const w = world();
  w.task.links.push({ kind: "pr", value: LINK });
  seed(w);
  // When
  await hub.closeTask(shown(w));
  // Then
  assert.equal(w.asks.length, 1);
});

test("ticket: unknown while GitHub is down, said, then asked when it is back", async () => {
  // Given
  const w = world();
  w.ghDown = true;
  seed(w);
  await hub.closeTask(shown(w));
  const before = [w.asks.length, w.store["hub.unasked"]];
  w.ghDown = false;
  // When
  await hub.settleAsks();
  // Then
  assert.deepEqual(before, [0, ["t-1"]]);
  assert.ok(w.notes.some((n) => /bad gateway/.test(n)));
  assert.deepEqual([w.asks.length, w.store["hub.unasked"]], [1, []]);
});

test("ticket: asked only of a task that is closed, kept until it is", async () => {
  // Given
  const w = world();
  seed(w);
  w.store["hub.unasked"] = ["t-1"];
  // When
  await hub.settleAsks();
  // Then
  assert.deepEqual([w.asks, w.store["hub.unasked"]], [[], ["t-1"]]);
});

test("ticket: another question under its key is said", async () => {
  // Given
  const w = world();
  w.differs = true;
  seed(w);
  // When
  await hub.closeTask(shown(w));
  // Then
  assert.ok(w.notes.some((n) => /another question/i.test(n)));
});

test("answer: a yes by a person on a closed task moves the ticket, once", async () => {
  // Given
  const w = world();
  w.task.status = "concluded";
  w.decisions.push(answered("close-ticket"));
  w.store["hub.data"] = null;
  seed(w);
  setting(w, "mcp__j__transitionJiraIssue");
  // When
  await hub.settleDecisions();
  await hub.settleDecisions();
  // Then
  assert.deepEqual(names(w), ["hub.run=close-ticket"]);
});

// `yq` answers every key of state.yaml with this.
function setting(w, value) {
  const exec = w.exec;
  w.exec = (cmd, args) => (cmd === "yq" ? Promise.resolve(ok(args[1].startsWith(".close_ticket_tool") ? value : "")) : exec(cmd, args));
}

test("answer: lessons go to the project of the settings; without one the run fails and says so", async () => {
  for (const [project, runs, said] of [["notes", 1, /^$/], ["", 0, /keep_project/]]) {
    // Given
    const w = world();
    w.task.status = "concluded";
    w.decisions.push(answered("keep", { answer: ["a lesson"] }));
    seed(w);
    const exec = w.exec;
    w.exec = (cmd, args) => (cmd === "yq" ? Promise.resolve(ok(args[1].startsWith(".keep_project") ? project : "")) : exec(cmd, args));
    // When
    await hub.settleDecisions();
    // Then
    const [f] = hub.followups();
    assert.deepEqual([w.runs.length, f.lessons], [runs, ["a lesson"]]);
    assert.match(f.summary, said);
    if (runs) assert.ok(w.runs[0].some((a) => a.includes('project "notes"')));
  }
});

test("answer: nothing starts from a reopened task, an agent's answer, or a ticket that is held or has a PR", async () => {
  for (const [why, given] of [
    ["reopened", (w) => (w.task.status = "in_progress")],
    ["agent", (w) => (w.decisions[0].closed_by = "claude:abc")],
    ["shared", (w) => w.others.push({ id: "t-2", title: "o", status: "ready", links: [{ kind: "jira", value: "AB-1" }] })],
    ["open PR", (w) => w.openPrs.push({ url: "u", title: "AB-1 fix", headRefName: "b" })],
    ["not the board's question", (w) => (w.decisions[0].question = "Keep this?")],
    ["a question for no ticket", (w) => { w.others.push({ id: "t-2", title: "o", status: "ready", links: [{ kind: "jira", value: "AB-1" }] }); w.decisions[0].question = closeQuestion(undefined); }],
  ]) {
    // Given
    const w = world();
    w.task.status = "concluded";
    w.decisions.push(answered("close-ticket"));
    given(w);
    seed(w);
    setting(w, "mcp__j__transitionJiraIssue");
    // When
    await hub.settleDecisions();
    // Then
    assert.deepEqual(w.runs, [], why);
    assert.equal(w.notes.length, 1, why);
  }
});

test("answer: an agent's choice of lessons is said once and stored nowhere", async () => {
  // Given
  const w = world();
  w.task.status = "concluded";
  w.decisions.push(answered("keep", { answer: ["a"], closed_by: "claude:abc" }));
  seed(w);
  // When
  await hub.settleDecisions();
  await hub.settleDecisions();
  // Then
  assert.deepEqual([w.runs, w.notes.length], [[], 1]);
});

test("claim: a mkdir that fails for another reason is said", async () => {
  // Given
  const w = world();
  w.task.status = "concluded";
  w.mkdirError = "Permission denied";
  w.decisions.push(answered("keep", { answer: ["a"] }));
  seed(w);
  // When
  await hub.settleDecisions();
  // Then
  assert.deepEqual(w.runs, []);
  assert.ok(w.notes.some((n) => /Permission denied/.test(n)));
});

test("run again: checked again, and once", async () => {
  for (const [why, change, runs] of [
    ["still a yes", () => {}, 1],
    ["answer now no", (w) => (w.decisions[0].answer = ["no"]), 0],
    ["question open again", (w) => (w.decisions[0].state = "open"), 0],
    ["answered by an agent", (w) => (w.decisions[0].closed_by = "claude:abc"), 0],
    ["task reopened", (w) => (w.task.status = "ready"), 0],
  ]) {
    // Given
    const w = world();
    w.task.status = "concluded";
    w.decisions.push(answered("close-ticket"));
    change(w);
    seed(w);
    setting(w, "mcp__j__transitionJiraIssue");
    const failed = { task: "t-1", name: "close-ticket", why: "d-1", at: 1, state: "failed" };
    w.store["hub.followups"] = [failed];
    // When
    await Promise.all([hub.runAgain(failed), hub.runAgain(failed)]);
    // Then
    assert.equal(w.runs.length, runs, why);
  }
});

test("run again: a close that never started asks the ticket question that was never asked", async () => {
  // Given
  const w = world();
  w.task.status = "concluded";
  seed(w);
  const failed = { task: "t-1", name: "close", why: "closed from the board", at: 1, state: "failed", prs: [] };
  // When
  await hub.runAgain(failed);
  // Then
  assert.deepEqual([names(w), w.asks.length], [["hub.run=close"], 1]);
});

test("done button: a tree that cannot be read is said, not taken as clean", async () => {
  // Given
  const w = world();
  w.treeLost = true;
  seed(w);
  // When
  const warning = await hub.closeWarning({ ...shown(w), repos: ["web"], branch: "b" });
  // Then
  assert.equal(warning, "tree unchecked");
});

test("run again: a failed read is said and claims nothing", async () => {
  // Given
  const w = world();
  w.task.status = "concluded";
  seed(w);
  const exec = w.exec;
  w.exec = (cmd, args) => (cmd === "astern" && args[0] === "decisions" ? Promise.resolve(no("daemon unreachable", 5)) : exec(cmd, args));
  const failed = { task: "t-1", name: "close", why: "closed from the board", at: 1, state: "failed", prs: [] };
  // When
  await hub.runAgain(failed);
  // Then
  assert.deepEqual([[...w.dirs], w.runs], [[], []]);
  assert.ok(w.notes.some((n) => /daemon unreachable/.test(n)));
});

test("ticket: a linked PR in an unknown state keeps the question back", async () => {
  // Given
  const w = world();
  w.task.links.push({ kind: "pr", value: LINK });
  w.linked.state = "SOMETHING";
  seed(w);
  // When
  await hub.closeTask(shown(w));
  // Then
  assert.deepEqual([w.asks, w.store["hub.unasked"]], [[], ["t-1"]]);
});

test("ticket: a linked PR that cannot be read shows once, dismissable, and is not waited for", async () => {
  // Given
  const w = world();
  w.task.links.push({ kind: "pr", value: LINK });
  const exec = w.exec;
  w.exec = (cmd, args) => (cmd === "gh" && args[1] === "view" ? Promise.resolve(no("GraphQL: Could not resolve to a PullRequest with the number of 9.")) : exec(cmd, args));
  seed(w);
  await hub.closeTask(shown(w));
  // When
  await hub.settleAsks();
  // Then
  assert.deepEqual([w.asks, w.store["hub.unasked"]], [[], []]);
  const row = hub.followups().filter((f) => f.name === "ticket");
  assert.equal(row.length, 1);
  assert.match(row[0].summary, /pull\/9/);
  assert.equal(row[0].state, "failed");
  // Run again asks, once the link reads.
  w.exec = exec;
  await hub.runAgain(row[0]);
  assert.deepEqual([w.asks.length, hub.followups().filter((f) => f.name === "ticket")], [1, []]);
});

test("claim: the same failure is said once", async () => {
  // Given
  const w = world();
  w.task.status = "concluded";
  w.mkdirError = "Read-only file system";
  w.decisions.push(answered("keep", { id: "d-77", answer: ["a"] }));
  seed(w);
  // When
  await hub.settleDecisions();
  await hub.settleDecisions();
  // Then
  assert.equal(w.notes.filter((n) => /Read-only/.test(n)).length, 1);
});

test("answer: given on the board, it is recorded as mine", async () => {
  // Given
  const w = world();
  seed(w);
  const calls = [];
  const exec = w.exec;
  w.exec = (cmd, args) => (args[0] === "answer" && calls.push(args), exec(cmd, args));
  // When
  await hub.answerDecision({ id: "d-1", task: "t-1" }, ["yes"]);
  await hub.answerDecision({ id: "d-2", task: "t-1" }, ["typed"], { free: true });
  // Then
  assert.deepEqual(calls, [["answer", "d-1", "--author=board", "--", "yes"], ["answer", "d-2", "--author=board", "--text=typed"]]);
});

const SID = "0123abcd-0000-4000-8000-000000000000";
const question = (o) => ({ id: "d-1", task: "t-1", key: "scope", state: "open", question: "Which one?", author: `claude:${SID}`, ...o });
// t1 is the session that asked; `sent`: what is typed in terminals.
function asked(status = "idle") {
  const w = world();
  w.status = status;
  w.agents = () => (w.status ? [{ address: "t1", space: "sp1", app: "claude-code", status: w.status }] : []);
  w.sent = [];
  const exec = w.exec;
  w.exec = (cmd, args) => (cmd === "hc" && args[0] === "send" && w.sent.push(args.slice(1)), exec(cmd, args));
  seed(w);
  return w;
}

test("answer: an agent's question has it typed in the agent's terminal, on one line", async () => {
  // Given
  const w = asked();
  // When
  await hub.answerDecision(question(), ["a", "b"]);
  await hub.answerDecision(question({ id: "d-2" }), [`one\ntwo ${"x".repeat(300)}`], { free: true });
  // Then
  assert.deepEqual(w.sent, [["t1", "Answer to d-1, already recorded on the task (Which one?): a, b"], ["t1", `Answer to d-2, already recorded on the task (Which one?): one two ${"x".repeat(300)}`]]);
});

test("answer: the session that asked before the task's agent, else the task's agent", async () => {
  // Given: two agents in the task's space, t2 the one that asked
  const w = asked();
  w.agents = () => ["t1", "t2"].map((address) => ({ address, space: "sp1", app: "claude-code", status: "idle" }));
  w.terminals = () => [{ address: "t2", labels: { "claude.session": SID } }];
  w.store["hub.data"].tasks = [{ id: "t-1", herdr: "sp1" }];
  w.task.links = [{ kind: "session", value: "herdr:sp1" }];
  // When
  await hub.answerDecision(question(), ["a"]);
  await hub.answerDecision(question({ id: "d-2", author: "claude:gone" }), ["a"]);
  // Then
  assert.deepEqual(w.sent.map((s) => s[0]), ["t2", "t1"]);
});

test("answer: kept at a permission prompt, then sent once, by two copies of the mod", async () => {
  // Given
  const w = asked("blocked");
  const other = await import("./data.js?copy");
  // When
  await hub.answerDecision(question(), ["a"]);
  await other.settleAnswers();
  assert.deepEqual([w.sent, w.store["hub.answers"].length], [[], 1]);
  w.status = "idle";
  await Promise.all([hub.settleAnswers(), other.settleAnswers()]);
  await hub.settleAnswers();
  // Then
  assert.deepEqual([w.sent.length, w.store["hub.answers"]], [1, []]);
});

test("answer: with no live agent nothing is sent, and it is said", async () => {
  const w = asked(null);
  await hub.answerDecision(question(), ["a"]);
  await hub.settleAnswers();
  assert.deepEqual([w.sent, w.notes.filter((n) => /kept on the task/.test(n)).length], [[], 1]);
});

test("answer: the board's own questions, mine and a dismissed one wake nobody", async () => {
  const w = asked();
  for (const key of ["repo", "keep", "close-ticket"]) await hub.answerDecision(question({ key }), ["a"]);
  await hub.answerDecision(question({ author: "board" }), ["a"]);
  w.decisions.push(question());
  await hub.withdrawDecision(question());
  assert.deepEqual(w.sent, []);
});

// The `astern record` calls and what is typed, in order.
function recording(w, code = () => Promise.resolve(ok())) {
  const log = [];
  const exec = w.exec;
  w.exec = (cmd, args, o) => {
    if (cmd === "zsh" && args[0] === "-fc") return log.push(["record", args[4], JSON.parse(args[5])]), code();
    if (cmd === "hc" && args[0] === "send") log.push(["send", args[2], Date.now()]);
    return exec(cmd, args, o);
  };
  return log;
}

test("wake: an answer is recorded on its task as a wake, dated before it is typed", async () => {
  // Given
  const w = asked();
  const log = recording(w);
  // When
  await hub.answerDecision(question(), ["a"]);
  // Then
  const [record, send] = ["record", "send"].map((kind) => log.find((x) => x[0] === kind));
  const { at, ...fact } = record[2];
  assert.deepEqual([record[1], fact], ["t-1", { fact: "wake", session: SID, by: "board", why: "answer d-1" }]);
  assert.ok(at <= send[2]);
});

test("wake: a record that fails or never ends does not hold the message, nor is one made without a task", async () => {
  const w = asked();
  let failing = () => new Promise(() => {});
  const log = recording(w, () => failing());
  await hub.say("t1", "one", { task: "t-1", why: "CI red" });
  failing = () => Promise.reject(new Error("boom"));
  await hub.say("t1", "two", { task: "t-1", why: "CI red" });
  await hub.say("t1", "mine");
  await hub.say("t1", "no task", { why: "CI red" });
  assert.deepEqual([log.filter((x) => x[0] === "send").length, log.filter((x) => x[0] === "record").length, w.notes], [4, 2, []]);
});

test("record: an astern without it is asked once, and nothing is said", async () => {
  const w = asked();
  w.store["hub.bin"] = { astern: "/old/astern" };
  const log = recording(w, () => Promise.resolve(no("unrecognized subcommand 'record'", 2)));
  const other = await import("./data.js?old");
  for (const text of ["one", "two"]) {
    await other.say("t1", text, { task: "t-1", why: "CI red" });
    await new Promise((r) => setImmediate(r));
  }
  assert.deepEqual([log.map((x) => x[0]).filter((x) => x === "record").length, log.filter((x) => x[0] === "send").length, w.notes], [1, 2, []]);
});

test("steps: a task's changed PR is asked and recorded once, again only when it changes, and not with an old astern", async () => {
  // Given: t-1's PR, and one of no task
  const w = asked();
  w.store["hub.bin"] = { astern: "/new/astern" };
  const log = recording(w);
  const exec = w.exec;
  let queries = 0;
  w.exec = (cmd, args, o) => (cmd === "gh" ? (queries++, Promise.resolve(ok({ data: { resource: { createdAt: "2026-12-01T10:00:00Z",
    timelineItems: { nodes: [] }, commits: { nodes: [] } } } }))) : exec(cmd, args, o));
  const pr = { url: LINK, title: "y", branch: "z", updated: 1 };
  const d = { gh: true, astern: true, tasks: [{ id: "t-1", prLinks: [LINK], updated_at: 1 }], done: [], mine: [pr], merged: [{ ...pr, url: "other" }] };
  // When / Then
  await hub.recordSteps(d);
  await hub.recordSteps(d);
  assert.deepEqual([queries, log], [1, [["record", "t-1", [{ fact: "pull_request", url: LINK, step: "opened", at: Date.parse("2026-12-01T10:00:00Z") }]]]]);
  await hub.recordSteps({ ...d, mine: [{ ...pr, ci: "FAILURE" }] });
  assert.equal(queries, 2);
  // An astern without `record`: one try, then GitHub is not even asked.
  w.store["hub.bin"] = { astern: "/old2/astern" };
  const exec2 = w.exec;
  w.exec = (cmd, args, o) => (cmd === "zsh" && args[0] === "-fc" ? Promise.resolve(no("unrecognized subcommand", 2)) : exec2(cmd, args, o));
  const old = await import("./data.js?steps");
  for (const updated of [2, 3]) await old.recordSteps({ ...d, mine: [{ ...pr, updated }] });
  assert.deepEqual([queries, w.notes], [3, []]);
});

test("done button: an open linked PR is said", async () => {
  // Given
  const w = world();
  w.linked.state = "OPEN";
  seed(w);
  // When
  const warning = await hub.closeWarning({ ...shown(w), repos: [], branch: undefined, prLinks: [LINK] });
  // Then
  assert.equal(warning, "open PR");
});

test("done button: an agent whose folder is unknown leaves the tree unchecked", async () => {
  // Given
  const w = world();
  const exec = w.exec;
  w.exec = (cmd, args) => (cmd === "hc" ? Promise.resolve(no("no such terminal")) : exec(cmd, args));
  seed(w);
  // When
  const warning = await hub.closeWarning({ ...shown(w), repos: [], branch: "b" });
  // Then
  assert.equal(warning, "tree unchecked");
});

test("tools: looked up at each start, over the path kept on disk, and again after astern failed, whoever calls it", async () => {
  for (const [name, call] of [["refresh", (m) => m.fetchData()], ["reload", (m) => m.reloadTasks()], ["add", (m) => m.addTask("x")]]) {
    // Given
    const w = world();
    w.ghDown = true;
    w.readTextFile = async () => "";
    let installed = "0.0.5", lookups = 0, called = [];
    const exec = w.exec;
    w.exec = async (cmd, args) => {
      if (cmd === "zsh") { lookups++; return ok(`astern=/v/${installed}/astern\n`); }
      if (!cmd.endsWith("/astern")) return exec(cmd, args);
      called.push(cmd.split("/")[2]);
      if (!cmd.includes(installed)) return no("this database is newer");
      return args[0] === "add" ? ok({ created: false, task: { id: "t-1", status: "ready", title: "x" } }) : exec("astern", args);
    };
    w.store["hub.bin"] = { astern: "/v/0.0.4/astern" };
    const started = await import(`./data.js?${name}`);
    const versions = async () => { called = []; await call(started); return [...new Set(called)]; };
    // When
    const seen = [await versions(), await versions(), lookups];
    installed = "0.0.6";
    seen.push(await versions(), await versions(), lookups);
    // Then
    assert.deepEqual(seen, [["0.0.5"], ["0.0.5"], 1, ["0.0.5"], ["0.0.6"], 2], name);
  }
});

test("tools: an update is found while the old astern still works, and a lookup that fails keeps the paths known", async (t) => {
  // Given
  const w = world();
  t.mock.timers.enable({ apis: ["Date"], now: 1e12 });
  let installed = "0.0.7", broken = false, called = [];
  const exec = w.exec;
  w.exec = async (cmd, args) => {
    if (cmd === "zsh") return broken ? no("killed") : ok(`astern=/v/${installed}/astern\n`);
    if (cmd.endsWith("/astern")) called.push(cmd.split("/")[2]);
    return exec(cmd.endsWith("/astern") ? "astern" : cmd, args);
  };
  const started = await import("./data.js?stale");
  const versions = async () => { called = []; await started.reloadTasks(); return [...new Set(called)]; };
  const seen = [await versions()];
  // When
  installed = "0.0.8";
  seen.push(await versions());
  t.mock.timers.tick(5 * 60_000 + 1);
  seen.push(await versions());
  broken = true;
  t.mock.timers.tick(5 * 60_000 + 1);
  seen.push(await versions());
  // Then
  assert.deepEqual(seen, [["0.0.7"], ["0.0.7"], ["0.0.8"], ["0.0.8"]]);
});

test("tools: an astern refused by a newer daemon (exit 8) is looked up again", async () => {
  // Given
  const w = world();
  const exec = w.exec;
  let installed = "0.0.8";
  w.exec = async (cmd, args) => {
    if (cmd === "zsh") return ok(`astern=/v/${installed}/astern\n`);
    if (!cmd.endsWith("/astern")) return exec(cmd, args);
    return cmd.includes(installed) ? exec("astern", args) : no("the daemon is astern 0.0.9, newer than this 0.0.8", 8);
  };
  const started = await import("./data.js?outdated");
  await started.reloadTasks();
  // When
  installed = "0.0.9";
  const refused = await started.reloadTasks();
  const found = await started.reloadTasks();
  // Then
  assert.deepEqual([refused.astern, found.astern, w.store["hub.bin"].astern], [false, true, "/v/0.0.9/astern"]);
});

test("routine: a task's pull request run goes through astern, any other as before", async () => {
  // Given
  const w = world();
  w.store["hub.bin"].astern = "/bin/astern";
  const pr = { url: "u", repo: "kube", number: 12, branch: "b", title: "t" };
  // When
  await hub.runRoutine({ name: "close", run: "echo hi" }, { event: "ci-passed", task: "t-1", pr });
  await hub.runRoutine({ name: "close", run: "echo hi" }, { event: "ci-passed", pr });
  await hub.runRoutine({ name: "sweep", run: "echo hi" }, undefined, "scheduled · daily 09:00");
  // Then
  const argv = w.runs.map((a) => a.slice(a.indexOf("--") + 1));
  assert.deepEqual(argv[0].slice(0, 2), ["zsh", "-f"]);
  assert.deepEqual(argv[0].slice(4, 9), ["zsh", "/bin/astern", "t-1", "close", "ci-passed kube#12"]);
  assert.deepEqual([argv[1].slice(0, 2), argv[1].length, argv[2]], [["zsh", "-lic"], 3, ["zsh", "-lic", "echo hi"]]);
});

test("routine: one due as the hub starts gets this start's astern, not the path kept on disk", async () => {
  // Given
  const w = world();
  w.store["hub.bin"] = { astern: "/v/0.0.4/astern" };
  const exec = w.exec;
  w.exec = async (cmd, args) => (cmd === "zsh" ? ok("astern=/v/0.0.5/astern\nCLAUDE_CONFIG_DIR=/cfg") : exec(cmd, args));
  const started = await import("./data.js?routine");
  // When
  await started.runRoutine({ name: "fix", run: "echo hi" }, { event: "ci-passed", task: "t-1", pr: { url: "u", repo: "kube", number: 12, branch: "b", title: "t" } });
  // Then
  assert.ok(w.runs[0].includes("/v/0.0.5/astern"), w.runs[0].join(" "));
  assert.equal(w.runs[0].at(-1), "/cfg", "and the folder of my Claude settings");
});

test("routine: its run is not the board's, even under one of its names", async () => {
  // Given: the board's close run has not started, a routine named close is running on the task
  const w = world();
  seed(w);
  w.store["hub.followups"] = [{ task: "t-1", name: "close", why: "closed from the board", at: Date.now(), state: "starting" }];
  const routine = { name: "close", why: "ci-passed kube#12", state: "running", started_at: Date.now() + 1 };
  const exec = w.exec;
  w.exec = (cmd, args) => (args[0] === "runs" ? Promise.resolve(ok([routine])) : exec(cmd, args));
  // When
  await hub.pollFollowups();
  // Then
  assert.equal(w.store["hub.running"], 0);
  assert.equal(hub.followups()[0].state, "starting");
});

const keeps = (w) => w.decisions.filter((d) => d.key === "keep");
const open = (w) => keeps(w).filter((d) => d.state === "open");
const texts = (n) => Array.from({ length: n }, (_, i) => ({ text: `lesson ${i + 1}` }));

test("done: the recorded lessons are asked at once, the newest 20, with no run", async () => {
  // Given
  const w = world();
  w.lessons = [...texts(22), { text: "-b 'q' $(rm x)" }];
  seed(w);
  // When
  await hub.closeTask(shown(w));
  // Then
  assert.deepEqual([w.runs, hub.followups(), open(w).length], [[], [], 1]);
  assert.deepEqual(open(w)[0].options, w.lessons.slice(-20).map((l) => l.text));
  assert.ok(w.asks[0].includes("--multi") && w.asks[0].includes("--option=-b 'q' $(rm x)"));
  assert.equal(w.asks.length, 2, "and the ticket");
});

test("done: with no lesson, or an astern with no `lessons`, the close run of before", async () => {
  for (const exit of [0, 2]) {
    // Given
    const w = world();
    w.lessonsExit = exit;
    seed(w);
    // When
    await hub.closeTask(shown(w));
    await hub.settleAsks();
    // Then
    assert.deepEqual([names(w), keeps(w), hub.followups().filter((f) => f.pending)], [["hub.run=close"], [], []], `exit ${exit}`);
  }
});

test("done: lessons not read, or not asked, is said, kept and tried again", async () => {
  for (const [why, fail, mend] of [
    ["read", (w) => (w.lessonsExit = 5), (w) => (w.lessonsExit = 0)],
    ["ask", (w) => (w.askRefused = true), (w) => (w.askRefused = false)],
  ]) {
    // Given
    const w = world();
    w.task.id = "t-1";
    w.lessons = [{ text: why }];
    fail(w);
    seed(w);
    await hub.closeTask(shown(w));
    await hub.pollFollowups();
    const before = [w.runs.length, open(w).length, hub.followups().map((f) => [f.name, f.state, f.pending])];
    mend(w);
    // When
    await hub.settleAsks();
    // Then
    assert.deepEqual(before, [0, 0, [["close", "starting", true]]], why);
    assert.equal(w.notes.filter((n) => /lessons not asked yet/.test(n)).length, 1, why);
    assert.deepEqual([open(w)[0].options, hub.followups()], [[why], []]);
  }
});

test("done: two copies settling the same close leave one question, or one run", async () => {
  for (const lessons of [[{ text: "a" }], []]) {
    // Given
    const w = world();
    w.task.status = "concluded";
    w.lessons = lessons;
    seed(w);
    w.store["hub.followups"] = [{ task: "t-1", name: "close", why: "closed from the board", at: 1, state: "starting", pending: true, prs: [] }];
    const other = await import("./data.js?copy");
    // When
    await Promise.all([hub.settleAsks(), other.settleAsks()]);
    // Then
    assert.deepEqual([open(w).length, w.runs.length], lessons.length ? [1, 0] : [0, 1]);
  }
});

// A `keep` question the close run asked, on a closed task.
function proposed(options) {
  const w = world();
  w.task.status = "concluded";
  w.decisions.push({ id: "d-1", task: "t-1", key: "keep", state: "open", options });
  seed(w);
  return w;
}

test("lesson of my own: recorded as mine, the question asked again with its proposals and it", async () => {
  // Given
  const w = proposed(["p1", "p2", "p3"]);
  const calls = [];
  const exec = w.exec;
  w.exec = (cmd, args) => (args[0] === "learn" && calls.push(args), exec(cmd, args));
  // When
  const mine = await hub.learnLesson(w.decisions[0], "-mine");
  // Then
  assert.deepEqual(calls, [["learn", "--json", "--author=board", "--", "t-1", "-mine"]]);
  assert.equal(mine, "-mine");
  assert.deepEqual([keeps(w)[0].state, open(w).map((d) => d.options), hub.followups()], ["withdrawn", [["p1", "p2", "p3", "-mine"]], []]);
});

test("lesson of my own: refused, the question stays as it is", async () => {
  // Given
  const w = proposed(["p1"]);
  // When
  const mine = await hub.learnLesson(w.decisions[0], "x".repeat(201));
  // Then
  assert.deepEqual([mine, open(w).map((d) => d.id), w.notes.length], [null, ["d-1"], 1]);
});

test("lesson of my own: a second ask that failed is tried again, proposals kept", async () => {
  // Given
  const w = proposed(["p1"]);
  w.askRefused = true;
  await hub.learnLesson(w.decisions[0], "mine");
  const before = [open(w).length, hub.followups().map((f) => f.pending)];
  w.askRefused = false;
  // When
  await hub.settleAsks();
  // Then
  assert.deepEqual(before, [0, [true]]);
  assert.deepEqual([open(w).map((d) => d.options), hub.followups()], [[["p1", "mine"]], []]);
});

test("lesson of my own: nothing asked again over an answer given meanwhile", async () => {
  // Given
  const w = proposed(["p1"]);
  const decision = { ...w.decisions[0] };
  w.decisions[0].state = "answered";
  // When
  await hub.learnLesson(decision, "mine");
  // Then
  assert.deepEqual([keeps(w).length, w.asks, hub.followups()], [1, [], []]);
});

// ---- Start and Drop ----
// The world with t-1 `ready`, and every step a start takes recorded in `w.steps`. `w.fail`: the step that fails.
function ready(over = {}) {
  const w = world();
  Object.assign(w.task, { status: "ready", title: "Fix the thing", brief: "## Goal\nx", repos: ["web"], links: [{ kind: "jira", value: "AB-1" }] }, over);
  Object.assign(w, { steps: [], fail: null, settings: { close_ticket_tool: "mcp__j__transitionJiraIssue" }, spaces_: [] });
  w.readTextFile = async () => "## When done\nLink <id>.\n";
  const exec = w.exec;
  const step = (name, detail) => {
    w.steps.push([name, detail]);
    return w.fail === name ? no(`${name} failed`) : null;
  };
  w.exec = async (cmd, args, opts) => {
    const [a] = args;
    if (cmd === "zsh" && args[1].includes("HUB-TREE")) return step("tree", args.slice(3)) ?? ok("noise\nHUB-TREE /trees/web\n");
    if (cmd === "zsh" && a === "-fc") return step("brief", args.at(-1)) ?? ((w.task.brief = args.at(-1)), ok());
    if (cmd === "yq") return ok(w.settings[args[1].match(/^\.(\w+)/)[1]] ?? "");
    if (cmd === "herdr-app" && args[1] === "space.new") return step("space", JSON.parse(args[2])) ?? ok({ space: "sp9", terminal: "t9" });
    if (cmd === "herdr-app") return step("close", JSON.parse(args[2])) ?? ok();
    if (cmd === "astern" && a === "update") return step("link", args.slice(2)) ?? ok();
    if (cmd === "astern" && a === "move") {
      const refused = step("move", args.slice(2));
      if (!refused) w.task.status = args[2];
      return refused ?? ok();
    }
    return exec(cmd, args, opts);
  };
  w.setShared("hub.data", { astern: true, old: false, tasks: [], decisions: w.decisions, mine: [], merged: [] });
  return w;
}
const did = (w) => w.steps.map((s) => s[0]);
const detail = (w, name) => w.steps.find((s) => s[0] === name)?.[1];

test("start: branch, brief, space, links, status, then the ticket, with no /hub sent", async () => {
  // Given
  const w = ready();
  // When
  await hub.startTask("t-1");
  // Then
  assert.deepEqual(did(w), ["tree", "brief", "space", "link", "move"]);
  assert.deepEqual(detail(w, "tree"), ["web", "ab-1-fix-the-thing"]);
  assert.equal(detail(w, "brief"), "## Goal\nx\n\n## When done\nLink t-1.\n");
  const space = detail(w, "space");
  assert.deepEqual([space.name, space.folder, space.focus], ["t-1 Fix the thing", "/trees/web", false]);
  assert.deepEqual(space.argv.slice(3), ["zsh", "t-1", "", detail(w, "brief")]);
  assert.deepEqual(detail(w, "link"), ["--link", "session:herdr:sp9", "--link", "branch:ab-1-fix-the-thing"]);
  assert.deepEqual(detail(w, "move"), ["in_progress"]);
  assert.deepEqual(names(w), ["hub.run=start-ticket"]);
  assert.ok(w.runs[0].some((a) => a.includes("AB-1") && a.includes("transition id 31")));
  assert.deepEqual(hub.followups().map((f) => f.name), ["start-ticket"]);
});

test("start: no repo starts in ~/.hub/work with no git step; a linked branch and the command setting are kept", async () => {
  // Given
  const w = ready({ repos: [], links: [{ kind: "session", value: "herdr:spOld" }] });
  w.settings.start_claude = "codex --full";
  const made = [];
  const exec = w.exec;
  w.exec = (cmd, args, opts) => (cmd === "mkdir" ? (made.push(args.join(" ")), Promise.resolve(ok())) : exec(cmd, args, opts));
  // When
  await hub.startTask("t-1");
  // Then
  assert.deepEqual(did(w), ["brief", "space", "link", "move"]);
  assert.deepEqual([detail(w, "space").folder, detail(w, "space").argv.at(-2)], ["/home/u/.hub/work", "codex --full"]);
  assert.deepEqual(made, ["-p /home/u/.hub/work"]);
  assert.deepEqual(detail(w, "link"), ["--link", "session:herdr:sp9", "--unlink", "session:herdr:spOld"]);
  assert.deepEqual(w.runs, [], "no ticket");

  const linked = ready({ links: [{ kind: "branch", value: "feat/mine" }] });
  await hub.startTask("t-1");
  assert.deepEqual([detail(linked, "tree"), detail(linked, "link")], [["web", "feat/mine"], ["--link", "session:herdr:sp9"]]);
});

test("start: two clicks start a task once", async () => {
  // Given
  const w = ready();
  // When
  await Promise.all([hub.startTask("t-1"), hub.startTask("t-1")]);
  // Then
  assert.equal(did(w).filter((s) => s === "space").length, 1);
});

test("start: a failing step leaves the task ready, nothing half linked, and a row to run again", async () => {
  for (const [fail, over, steps] of [
    ["tree", {}, ["tree"]],
    ["brief", {}, ["tree", "brief"]],
    ["space", {}, ["tree", "brief", "space"]],
    ["link", {}, ["tree", "brief", "space", "link", "close"]],
    ["move", {}, ["tree", "brief", "space", "link", "move", "link", "close"]],
    [null, { repos: ["../x"] }, []],
    [null, { brief: " " }, []],
  ]) {
    // Given
    const w = ready(over);
    w.fail = fail;
    // When
    await hub.startTask("t-1");
    // Then
    assert.deepEqual([did(w), w.task.status, w.runs], [steps, "ready", []], String(fail));
    const [row, ...more] = hub.followups();
    assert.deepEqual([row.name, row.state, more], ["start", "failed", []], String(fail));
    assert.equal(hub.queue().filter((x) => x.kind === "failed").length, 1);
    if (fail === "move") assert.deepEqual(w.steps[5][1], ["--unlink", "session:herdr:sp9", "--unlink", "branch:ab-1-fix-the-thing"]);
    if (fail === "link" || fail === "move") assert.deepEqual(detail(w, "close"), { id: "sp9", confirmed: true });
  }
});

test("start: run again starts it; a task that moved on is dropped from the Queue", async () => {
  for (const [status, spaces] of [["ready", 1], ["in_progress", 0]]) {
    // Given
    const w = ready();
    w.fail = "tree";
    await hub.startTask("t-1");
    w.fail = null;
    w.task.status = status;
    w.steps.length = 0;
    // When
    await hub.runAgain(hub.followups()[0]);
    // Then
    assert.equal(did(w).filter((s) => s === "space").length, spaces, status);
    assert.deepEqual(hub.followups().filter((f) => f.name === "start"), [], status);
  }
});

test("start: a ticket that cannot be moved is a Queue row, the start stands", async () => {
  // Given
  const w = ready();
  w.settings.close_ticket_tool = "";
  // When
  await hub.startTask("t-1");
  // Then
  assert.equal(w.task.status, "in_progress");
  assert.deepEqual(w.runs, []);
  const [row] = hub.followups();
  assert.deepEqual([row.name, row.state], ["start-ticket", "failed"]);
  assert.match(row.summary, /close_ticket_tool.*AB-1/);
  // Run again, once set.
  w.settings.close_ticket_tool = "mcp__j__transitionJiraIssue";
  await hub.runAgain(row);
  assert.deepEqual(names(w), ["hub.run=start-ticket"]);
});

test("start: left by an app that quit, it fails and can be run again", async () => {
  // Given
  const w = ready();
  w.store["hub.followups"] = [{ task: "t-1", name: "start", why: "started from the board", at: Date.now() - 16 * 60_000, state: "starting" }];
  // When
  await hub.pollFollowups();
  // Then
  assert.deepEqual([hub.followups()[0].state, hub.isStarting("t-1")], ["failed", false]);
});

test("start and drop: an astern too old sends the hub session, as Done does", async () => {
  for (const [call, command] of [[() => hub.startTask("t-1"), "/hub start t-1"], [() => hub.dropTask({ id: "t-1" }), "/hub drop t-1"]]) {
    // Given
    const w = ready();
    w.store["hub.data"].old = true;
    w.terminals = () => [{ address: "h", labels: { "hub.session": "hub" } }];
    const sent = [];
    const exec = w.exec;
    w.exec = (cmd, args) => (cmd === "hc" && args[0] === "send" ? (sent.push(args[2]), Promise.resolve(ok())) : exec(cmd, args));
    // When
    await call();
    // Then
    assert.deepEqual([sent, did(w)], [[command], []]);
  }
});

test("drop: dropped with its reason, then the ticket asked as after Done; a yes on the board moves it", async () => {
  // Given
  const w = ready();
  // When
  await hub.dropTask({ id: "t-1" }, "  no longer\nneeded ");
  // Then
  assert.deepEqual(detail(w, "move"), ["dropped", "--reason=no longer needed"]);
  assert.deepEqual(w.asks[0].slice(0, 2), ["t-1", dropQuestion("AB-1")]);
  assert.deepEqual([w.store["hub.unasked"], w.runs], [[], []], "no answer, ticket left as it is");
  w.decisions.push(answered("close-ticket", { question: dropQuestion("AB-1") }));
  await hub.reloadTasks();
  await hub.settleDecisions();
  assert.deepEqual(names(w), ["hub.run=close-ticket"]);
});

test("drop: no reason, no flag; a refused move asks nothing; a shared ticket is not asked", async () => {
  const w = ready();
  await hub.dropTask({ id: "t-1" });
  assert.deepEqual(detail(w, "move"), ["dropped"]);

  const refused = ready();
  refused.fail = "move";
  await hub.dropTask({ id: "t-1" }, "x");
  assert.deepEqual([refused.asks, refused.store["hub.unasked"]], [[], []]);

  const shared = ready();
  shared.others.push({ id: "t-2", title: "o", status: "ready", links: [{ kind: "jira", value: "AB-1" }] });
  await hub.dropTask({ id: "t-1" });
  assert.deepEqual(shared.asks, []);
  assert.ok(shared.notes.some((n) => /ticket left open/.test(n)));
});
