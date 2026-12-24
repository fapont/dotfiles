// node --test mods/hub/logic.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { fromAstern, costText, isTaskPr, columnOf, prActions, breaks, taskOfUrl, prState, parseOptions, parseDiff, reviewMessage, latestDone, prSteps } from "./logic.js";

const pr = (o) => ({ number: 1, title: "chore: x", url: "u1", repo: "s", branch: "", ...o });

test("PRs match a task by Jira key or branch", () => {
  assert.ok(isTaskPr({ jira: "MLP-2" }, pr({ title: "fix(MLP-2): y" })));
  assert.ok(isTaskPr({ branch: "mlp-3-z" }, pr({ branch: "mlp-3-z" })));
  assert.ok(!isTaskPr({ jira: "MLP-2" }, pr({})));
  // jira_links: PRs of the linked tickets (sub-tickets) belong to the task too.
  assert.ok(isTaskPr({ jira: "MLP-2", jira_links: ["MLP-5"] }, pr({ title: "feat(MLP-5): z" })));
  assert.ok(isTaskPr({ jira: "MLP-2", jira_links: ["MLP-5"] }, pr({ branch: "mlp-5-z" })));
  assert.ok(!isTaskPr({ jira: "MLP-2", jira_links: ["MLP-5"] }, pr({ title: "feat(MLP-6): z" })));
});

test("columns move with PRs", () => {
  const t = { status: "in_progress", jira: "MLP-2" };
  assert.equal(columnOf({ mine: [pr({ title: "MLP-2", isDraft: true })], merged: [] }, t), "in_progress");
  assert.equal(columnOf({ mine: [pr({ title: "MLP-2", isDraft: false })], merged: [] }, t), "review");
  assert.equal(columnOf({ mine: [], merged: [pr({ title: "MLP-2" })] }, t), "merged");
  assert.equal(columnOf({ mine: [], merged: [] }, { status: "ready" }), "ready");
});

test("actions, states and breaks", () => {
  const red = pr({ ci: "FAILURE" });
  assert.deepEqual(prActions([red]).map(([l]) => l), ["Fix CI"]);
  assert.equal(prState(red)[0], "Blocked: CI is failing");
  assert.equal(prState(pr({ ci: "SUCCESS", review: "APPROVED" }))[2], "Merge");
  assert.equal(prState(pr({ ci: "SUCCESS", review: "APPROVED", isDraft: true }))[2], "Mark ready");
  assert.equal(prState(pr({ ci: "PENDING" }))[0], "Waiting on checks");
  assert.deepEqual(prState(pr({ ci: "PENDING", review: "APPROVED", queue: { position: 1, state: "AWAITING_CHECKS" } })), ["In merge queue · 1 (next)", "working", null]);
  assert.equal(prState(pr({ ci: "SUCCESS", queue: { position: 3, state: "UNMERGEABLE" } }))[0], "Blocked: fails in merge queue");
  assert.equal(breaks(null, red), null, "first sight is not a transition");
  assert.equal(breaks({ u1: { ci: "PENDING" } }, red), "Fix CI");
  assert.equal(breaks({ u1: { ci: "FAILURE" } }, red), null, "once per transition");
  assert.equal(breaks({ u1: { ci: "SUCCESS" } }, pr({ ci: "SUCCESS", review: "CHANGES_REQUESTED" })), "Address review");
});

test("links find their task", () => {
  const d = { tasks: [{ id: "t-1", jira: "MLP-2" }, { id: "t-2", branch: "fix-x" }], mine: [pr({ url: "https://github.com/doctolib/s/pull/9", branch: "fix-x" })] };
  assert.equal(taskOfUrl(d, "https://doctolib.atlassian.net/browse/MLP-2?focus=1")?.id, "t-1");
  assert.equal(taskOfUrl({ tasks: [{ id: "t-9", jira: "MLP-2", jira_links: ["MLP-7"] }], mine: [] }, "https://doctolib.atlassian.net/browse/MLP-7")?.id, "t-9");
  assert.equal(taskOfUrl(d, "https://github.com/doctolib/s/pull/9/files")?.id, "t-2");
  assert.equal(taskOfUrl(d, "https://github.com/doctolib/s/pull/10"), undefined);
});

test("prompt options from a Claude screen", () => {
  const screen = ` Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for git push commands
   3. No, and tell Claude what to do differently (esc)
`;
  assert.deepEqual(parseOptions(screen).map((o) => o.label), ["Yes", "Yes, and don't ask again for git push commands", "No, and tell Claude what to do differently (esc)"]);
  assert.deepEqual(parseOptions("1. only one\n"), []);
  assert.deepEqual(parseOptions(screen)[1].keys, ["2"]);
  const trust = parseOptions(" Trusting this folder loads settings.\n\n ❯ No, exit\n   Yes, I trust this folder\n\n Enter to confirm · Esc to cancel\n");
  assert.deepEqual(trust.map((o) => [o.label, o.keys]), [["No, exit", ["enter"]], ["Yes, I trust this folder", ["down", "enter"]]]);
  assert.deepEqual(parseOptions("Plan:\n1. a\n2. b\nthen\n ❯ 1. Yes\n   2. No\n").map((o) => o.label), ["Yes", "No"]);
});

test("diffs and review messages", () => {
  const files = parseDiff(`diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 keep
-old
+new
 tail`);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, "src/a.ts");
  assert.deepEqual([files[0].add, files[0].del], [1, 1]);
  assert.deepEqual(files[0].lines.map((l) => [l.kind, l.old, l.new]), [["hunk", undefined, undefined], ["ctx", 1, 1], ["del", 2, undefined], ["add", undefined, 2], ["ctx", 3, 3]]);
  const msg = reviewMessage("local", [{ path: "src/a.ts", line: 2, code: "new", text: "name it better" }]);
  assert.match(msg, /1 comment\./);
  assert.match(msg, /src\/a\.ts:2 `new`\n  name it better/);
});

test("panel: comments message and brief criteria", async () => {
  const { commentsMessage, bulletsUnder } = await import("./logic.js");
  const pr = { repo: "s", number: 9 };
  const msg = commentsMessage([{ pr, path: "a.ts", line: 3, comments: [{ author: "bob", body: "rename\nthis", url: "u" }] }, { pr, comments: [{ author: "amy", body: "LGTM but", url: "v" }] }]);
  assert.match(msg, /- s#9 a\.ts:3 \(u\)\n  bob: rename this/);
  assert.match(msg, /- s#9 \(v\)\n  amy: LGTM but/);
  assert.deepEqual(bulletsUnder("# Goal\n- no\n## Acceptance criteria\n- [ ] one\n2. two\n## Next\n- no", /acceptance/i), ["one", "two"]);
});

test("checks sort worst first", async () => {
  const { checkSummary } = await import("./logic.js");
  const s = checkSummary([{ name: "b", bucket: "pass" }, { name: "a", bucket: "pending" }, { name: "c", bucket: "fail" }, { name: "d", bucket: "skipping" }]);
  assert.deepEqual(s.list.map((c) => c.name), ["c", "a", "b", "d"]);
  assert.equal(s.n.pending, 1);
  assert.ok(s.running);
  assert.ok(!checkSummary([]).running);
});

test("routines: when parses and schedules", async () => {
  const { parseWhen, nextRun } = await import("./logic.js");
  assert.deepEqual(parseWhen("manual"), { manual: true });
  assert.deepEqual(parseWhen("every 30m"), { every: 1_800_000 });
  assert.deepEqual(parseWhen("every 2h"), { every: 7_200_000 });
  assert.equal(parseWhen("daily 25:00"), null);
  assert.equal(parseWhen("funday 09:00"), null);
  assert.equal(parseWhen("tomorrow"), null);
  // Friday 2026-12-18 10:00 local.
  const fri = new Date(2026, 11, 18, 10, 0).getTime();
  assert.equal(nextRun("every 30m", fri), fri + 1_800_000);
  assert.equal(nextRun("daily 09:00", fri), new Date(2026, 11, 19, 9, 0).getTime());
  assert.equal(nextRun("daily 11:00", fri), new Date(2026, 11, 18, 11, 0).getTime());
  assert.equal(nextRun("weekdays 09:00", fri), new Date(2026, 11, 21, 9, 0).getTime()); // skips the weekend
  assert.equal(nextRun("mon,thu 14:00", fri), new Date(2026, 11, 21, 14, 0).getTime());
  assert.equal(nextRun("manual", fri), null);
  // Catch-up: last ran Thursday, app reopened Friday 10:00 → the Friday 09:00 slot is due.
  assert.ok(nextRun("daily 09:00", new Date(2026, 11, 17, 9, 0).getTime()) <= fri);
});

test("routines: events from GitHub changes", async () => {
  const { parseWhen, nextRun, prEvents, routinesFor, withEvent } = await import("./logic.js");
  assert.deepEqual(parseWhen("on ci-failed"), { on: "ci-failed" });
  assert.equal(parseWhen("on lunch"), null);
  assert.equal(nextRun("on ci-failed", 0), null);
  const a = { url: "a", repo: "kube", number: 1, branch: "b", title: "it's", ci: "PENDING" };
  const prev = { mine: [a], merged: [], reviews: [{ url: "r1" }] };
  assert.deepEqual(prEvents(null, prev), []);
  const next = { mine: [{ ...a, ci: "FAILURE", isConflicting: true }], merged: [], reviews: [{ url: "r1" }, { url: "r2", repo: "x" }, { url: "r3", bot: true }] };
  assert.deepEqual(prEvents(prev, next).map((e) => `${e.event}:${e.pr.url}`), ["ci-failed:a", "conflict:a", "review-requested:r2"]);
  assert.deepEqual(prEvents(prev, { mine: [], merged: [{ url: "a", repo: "kube" }], reviews: [] }).map((e) => e.event), ["merged"]);
  assert.deepEqual(prEvents(next, next), []);
  const rs = [{ name: "fix", when: "on ci-failed" }, { name: "kube", when: "on ci-failed", repo: "kube" }, { name: "web", when: "on ci-failed", repo: ["web"] }, { name: "off", when: "on ci-failed", paused: true }];
  assert.deepEqual(routinesFor(rs, { event: "ci-failed", pr: a }).map((r) => r.name), ["fix", "kube"]);
  const line = withEvent("echo $HUB_PR_TITLE", { event: "ci-failed", pr: a });
  assert.ok(line.startsWith("export HUB_EVENT='ci-failed' HUB_PR_URL='a' HUB_PR_REPO='kube' HUB_PR_NUMBER='1' HUB_PR_BRANCH='b' HUB_PR_TITLE='it'\\''s' HUB_PR_AGENT='' HUB_TASK_ID=''; echo"));
  assert.ok(withEvent("x", { event: "ci-failed", pr: a, agent: "t7" }).includes("HUB_PR_AGENT='t7'"));
  assert.equal(withEvent("x", null), "x");
});

test("routines: output kind and shell quoting", async () => {
  const { looksMarkdown, shq } = await import("./logic.js");
  assert.ok(looksMarkdown("Summary\n\n## PRs\n- api#1 waits"));
  assert.ok(looksMarkdown("| a | b |\n|---|---|"));
  assert.ok(!looksMarkdown("routine ran at 10:00\nfatal: unable to access github.com"));
  assert.equal(shq("it's"), `'it'\\''s'`);
});

test("review comments: state, wake and event", async () => {
  const { prState, breaks, prEvents, prActions, parseWhen } = await import("./logic.js");
  const p = { url: "a", repo: "kube", number: 1, title: "x", branch: "b", ci: "SUCCESS", review: "REVIEW_REQUIRED" };
  assert.deepEqual(prState({ ...p, threads: 2 }), ["Blocked: 2 open comments", "blocked", "Address comments"]);
  assert.equal(prState({ ...p, threads: 0 })[0], "Waiting for review");
  assert.equal(breaks({ a: { ci: "SUCCESS", threads: 0 } }, { ...p, threads: 1 }), "Address comments");
  assert.equal(breaks({ a: { ci: "SUCCESS" } }, { ...p, threads: 3 }), null, "count unknown before: no wake");
  assert.equal(breaks({ a: { ci: "SUCCESS", threads: 2 } }, { ...p, threads: 1 }), null, "a comment resolved: no wake");
  assert.deepEqual(prEvents({ mine: [{ ...p, threads: 0 }] }, { mine: [{ ...p, threads: 1 }] }).map((e) => e.event), ["review-comments"]);
  assert.deepEqual(prEvents({ mine: [p] }, { mine: [{ ...p, threads: 1 }] }), []);
  assert.ok(prActions([{ ...p, threads: 1 }]).find(([l]) => l === "Address comments")[1].includes("get my go"));
  assert.deepEqual(parseWhen("on review-comments"), { on: "review-comments" });
  // A draft whose CI turns green: its agent marks it ready; once only, and not for a ready PR.
  assert.equal(breaks({ a: { ci: "PENDING", threads: 0 } }, { ...p, isDraft: true, threads: 0 }), "Mark ready");
  assert.equal(breaks({ a: { ci: "SUCCESS", threads: 0 } }, { ...p, isDraft: true, threads: 0 }), null);
  assert.equal(breaks({ a: { ci: "PENDING", threads: 0 } }, { ...p, threads: 0 }), null);
  assert.ok(prActions([{ ...p, isDraft: true }]).find(([l]) => l === "Mark ready")[1].includes("gh pr ready"));
});

test("astern tasks as the views read them", () => {
  const link = (kind, value) => ({ kind, value });
  const t = fromAstern({ id: "t-002", title: "x", status: "in_progress", on_hold: null, updated_at: 5, cost_usd: null,
    links: [link("jira", "MLP-2"), link("jira_linked", "MLP-5"), link("jira_linked", "MLP-6"), link("slack", "s"), link("branch", "mlp-2-x"),
      link("session", "claude:abc"), link("session", "herdr:spOLD"), link("session", "herdr:spNEW")] });
  assert.deepEqual(t, { id: "t-002", title: "x", status: "in_progress", waiting_on: undefined, jira: "MLP-2", jira_links: ["MLP-5", "MLP-6"],
    branch: "mlp-2-x", prLinks: [], herdr: "spNEW", updated_at: 5, cost_usd: null, definition: undefined, brief: undefined, repos: [],
    refs: ["MLP-2", "MLP-5", "MLP-6", "s", "mlp-2-x", "claude:abc", "herdr:spOLD", "herdr:spNEW"] });
  assert.equal(columnOf({ mine: [pr({ branch: "mlp-2-x", isDraft: false })], merged: [] }, t), "review");
  const held = fromAstern({ id: "t-003", title: "y", status: "in_progress", on_hold: { reason: "Bob" }, links: [] });
  assert.deepEqual([held.status, held.waiting_on, held.jira, held.herdr], ["on_hold", "Bob", undefined, undefined]);
});

test("costs", () => {
  assert.deepEqual([null, 0, 0.004, 1.5].map(costText), ["", "$0.00", "<$0.01", "$1.50"]);
});

test("Done keeps the 20 latest concluded tasks, ties by id number", () => {
  const task = (id, updated_at, status = "concluded") => ({ id, updated_at, status });
  // The import gives every task one updated_at.
  const imported = Array.from({ length: 25 }, (_, i) => task(`t-${String(i + 1).padStart(3, "0")}`, 1));
  const got = latestDone([...imported, task("t-999", 1), task("t-1000", 1), task("t-002b", 2, "ready"), task("t-000", 2)]);
  assert.deepEqual(got.slice(0, 4).map((t) => t.id), ["t-000", "t-1000", "t-999", "t-025"]);
  assert.equal(got.length, 20);
});

test("queueOf: urgent first, oldest first, dismissed and working left out", async () => {
  const { queueOf } = await import("./logic.js");
  const a = (address, status, since, seq = 1) => ({ address, status, since, seq });
  const labels = { q: "❓ Which bucket?", s: "⛔ blocked: no access", d: "✓ finished", w: "❓ old question" };
  const merge = { url: "u", ci: "SUCCESS", review: "APPROVED", threads: 0, updated: 5 };
  const draft = { url: "v", ci: "SUCCESS", review: "APPROVED", isDraft: true, updated: 1 };
  const list = queueOf([a("d", "done", 1), a("q", "idle", 3), a("q2", "idle", 0), a("b", "blocked", 9), a("s", "idle", 4), a("w", "working", 0), a("x", "done", 2, 7)],
    (addr) => labels[addr], { x: 7 }, [merge, draft]);
  assert.deepEqual(list.map((i) => i.agent?.address ?? i.pr.url), ["b", "s", "q", "u", "d"]);
});

test("add: a definition's state and brief, and only its id in the command", async () => {
  const { defineArgs, editArgs } = await import("./logic.js");
  const t = fromAstern({ id: "t-1", title: "x", status: "captured", definition: { state: "done" }, brief: "B", repos: ["web"], links: [] });
  assert.deepEqual([t.definition, t.brief, t.repos], ["done", "B", ["web"]]);
  const args = defineArgs("t-12", "claude --model haiku; rm -rf /");
  assert.ok(args[1].endsWith("$w astern define --json t-12"));
  assert.ok(!args[1].includes("haiku"), "the setting is an argument, not shell text");
  assert.equal(args[3], "claude --model haiku; rm -rf /");
  for (const id of ["t-1; rm x", "-h", "t-", "d-1"]) assert.deepEqual([defineArgs(id), editArgs(id)], [null, null]);
});

test("add: repo folders and the likely ones", async () => {
  const { foldersOf, likelyRepos } = await import("./logic.js");
  assert.deepEqual(foldersOf("web/\nfile\n-opt/\n.hidden/\nwith space/\nsolid-snake/\nkube.io/\n"), ["web", "solid-snake", "kube.io"]);
  const folders = ["web", "solid-snake", "kube", "unused", "api"];
  const tasks = [{ repos: ["kube"] }, { repos: ["kube"] }, { repos: ["api"] }];
  assert.deepEqual(likelyRepos({ title: "Fix the snake", brief: "capital", refs: ["https://github.com/o/web/pull/1"] }, folders, tasks), ["web", "solid-snake", "kube", "api"]);
});

test("add: when a repo is asked, and linked", async () => {
  const { repoSteps, NO_REPO } = await import("./logic.js");
  const task = (o) => ({ id: "t-1", title: "web", status: "captured", definition: "done", repos: [], refs: [], ...o });
  const dec = (o) => ({ task: "t-1", state: "answered", answer: null, answer_text: null, ...o });
  const steps = (t, ...d) => repoSteps([task(t)], d, ["web"]);
  assert.deepEqual(steps({}), [{ id: "t-1", options: ["web"] }]);
  for (const t of [{ definition: "running" }, { definition: "failed" }, { definition: undefined }, { repos: ["web"] }, { status: "in_progress" }]) assert.deepEqual(steps(t), []);
  assert.deepEqual(steps({}, dec({ state: "open" })), []);
  assert.deepEqual(steps({}, dec({ state: "withdrawn" })), []);
  assert.deepEqual(steps({}, dec({ answer: [NO_REPO] })), []);
  assert.deepEqual(steps({ status: "ready" }, dec({ answer: ["web"] })), [{ id: "t-1", repo: "web" }]);
  assert.deepEqual(steps({}, dec({ answer_text: " web " })), [{ id: "t-1", repo: "web" }]);
  for (const bad of ["../etc", "/tmp/x", "--link=pr:x", "nope"]) assert.deepEqual(steps({}, dec({ answer_text: bad })), [{ id: "t-1", options: ["web"] }], "asked again, never linked");
  assert.deepEqual(repoSteps([task({})], [], []), []);
  assert.deepEqual(steps({ repos: ["Doctolib/api", "cli/cli"] }), [{ id: "t-1", drop: ["Doctolib/api", "cli/cli"], add: ["api"] }]);
  assert.deepEqual([steps({ repos: ["api"] }), steps({ repos: ["cli/cli"], status: "ready" })], [[], []], "not cloned yet, or set by hand");
  assert.deepEqual(steps({ repos: ["cli/cli"] }, dec({ id: "d-1", state: "open" })), [{ id: "t-1", drop: ["cli/cli"], add: [] }], "its question still stands");
});

test("add: what to review and decide waits in the queue", async () => {
  const { queueOf } = await import("./logic.js");
  const tasks = [{ id: "t-1", status: "captured", definition: "done", repos: [], updated_at: 2 },
    { id: "t-2", status: "ready", definition: undefined, repos: ["web"], updated_at: 1 },
    { id: "t-3", status: "captured", definition: "running", repos: [], updated_at: 1 }];
  const decisions = [{ id: "d-1", task: "t-1", state: "open", key: "repo", asked_at: 9 }, { id: "d-2", task: "t-2", state: "open", key: "repo", asked_at: 1 },
    { id: "d-3", task: "t-9", state: "open", key: "repo", asked_at: 1 }, { id: "d-4", task: "t-3", state: "answered", key: "repo", asked_at: 1 }];
  assert.deepEqual(queueOf([], () => null, {}, [], tasks, decisions).map((x) => [x.kind, x.task.id]), [["decision", "t-1"], ["review", "t-1"]]);
});

test("add: a slow refresh does not bring back an older task list", async () => {
  const { keepTasks } = await import("./logic.js");
  const d = (tasksAt, o) => ({ tasks: [tasksAt], done: [], closed: [], decisions: [], astern: true, tasksAt, mine: tasksAt, ...o });
  assert.deepEqual(keepTasks(undefined, d(1)), d(1));
  assert.deepEqual(keepTasks(d(1), d(2)), d(2));
  assert.deepEqual(keepTasks(d(5), d(2)), d(5, { mine: 2, old: undefined, notice: undefined }));
  const down = keepTasks(d(1), d(2, { astern: false, tasks: [], notice: "down" }));
  assert.deepEqual([down.tasks, down.notice, down.astern], [[1], "down", false]);
});

test("edit: saves what changed, and keeps the file whenever it could not", async () => {
  const { editArgs } = await import("./logic.js");
  const { execFileSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const run = (mode) => {
    const dir = fs.mkdtempSync(`${tmpdir()}/hub-edit-`);
    fs.mkdirSync(`${dir}/tmp`);
    const stub = (name, body) => fs.writeFileSync(`${dir}/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fs.writeFileSync(`${dir}/brief.json`, JSON.stringify({ brief: "one\n" }));
    stub("astern", `case $1 in show) cat ${dir}/brief.json;; update) [ ${mode} = refused ] && { echo "brief: too long" >&2; exit 3; }; cp "$4" ${dir}/saved;; esac`);
    stub("herdr-app", `echo "$@" >> ${dir}/app`);
    stub("hc", `echo "$@ $(ls ${dir}/tmp | wc -l | tr -d " ")" >> ${dir}/hc.log`);
    stub("editor", [mode !== "unchanged" && 'echo two >> "$1"', mode === "meanwhile" && `echo '{"brief":"theirs"}' > ${dir}/brief.json`,
      mode === "failing" && "exit 1"].filter(Boolean).join("\n") || ":");
    const out = execFileSync("zsh", ["-f", "-c", editArgs("t-1")[1]], { input: "\n", encoding: "utf8",
      env: { HOME: dir, TMPDIR: `${dir}/tmp`, EDITOR: `${dir}/editor`, HC_TERMINAL_ID: "t7", PATH: `${dir}:${process.env.PATH}` }, stdio: ["pipe", "pipe", "pipe"] });
    const read = (f) => (fs.existsSync(`${dir}/${f}`) ? fs.readFileSync(`${dir}/${f}`, "utf8") : null);
    const kept = fs.readdirSync(`${dir}/tmp`).map((f) => fs.readFileSync(`${dir}/tmp/${f}`, "utf8"));
    const got = { out, saved: read("saved"), app: read("app"), hc: read("hc.log"), kept };
    fs.rmSync(dir, { recursive: true });
    return got;
  };
  assert.deepEqual(run("saved"), { out: "", saved: "one\ntwo\n", app: "do hub.refresh\n", hc: "kill t7 0\n", kept: [] });
  assert.deepEqual(run("unchanged"), { out: "", saved: null, app: null, hc: "kill t7 0\n", kept: [] });
  for (const [mode, why] of [["refused", /not saved/i], ["meanwhile", /changed meanwhile/i], ["failing", /editor failed/i]]) {
    const got = run(mode);
    assert.deepEqual([got.saved, got.kept], [null, ["one\ntwo\n"]], mode);
    assert.equal(got.hc, "kill t7 1\n", `${mode}: the tab closes once read`);
    assert.match(got.out, why, mode);
    assert.match(got.out, /\/tmp\/brief\.\w+.*Press Enter/s, mode);
  }
});

test("repo: an answer is linked on any open task, a moot question withdrawn", async () => {
  const { repoSteps } = await import("./logic.js");
  const task = (status, o) => ({ id: "t-1", title: "x", status, definition: status === "captured" ? "done" : undefined, repos: [], refs: [], ...o });
  const answered = { id: "d-1", task: "t-1", state: "answered", answer: ["web"] };
  const open = { id: "d-2", task: "t-1", state: "open" };
  for (const s of ["captured", "ready", "in_progress", "on_hold"]) assert.deepEqual(repoSteps([task(s)], [answered], ["web"]), [{ id: "t-1", repo: "web" }], s);
  for (const s of ["ready", "in_progress", "on_hold"]) assert.deepEqual(repoSteps([task(s)], [], ["web"]), [], `${s}: no question`);
  assert.deepEqual(repoSteps([task("ready", { repos: ["kube"] })], [open], ["web"]), [{ withdraw: "d-2" }]);
  assert.deepEqual(repoSteps([], [open, answered], [], ["t-1"]), [{ withdraw: "d-2" }], "closed, even with no folder to offer");
  assert.deepEqual(repoSteps([], [open], ["web"], []), [], "a task not listed is left alone");
});

test("define: offered when it failed or never started", async () => {
  const { defineLabel } = await import("./logic.js");
  assert.equal(defineLabel({ status: "captured", definition: "failed" }, false), "Try again");
  assert.equal(defineLabel({ status: "captured" }, false), "Define");
  for (const [t, old] of [[{ status: "captured" }, true], [{ status: "captured", definition: "running" }, false],
    [{ status: "captured", definition: "done" }, false], [{ status: "ready" }, false]]) assert.equal(defineLabel(t, old), null);
});

test("errors: the command's own, not what the login shell said before it", async () => {
  const { errorLine, defineArgs, RUN_MARK } = await import("./logic.js");
  assert.ok(defineArgs("t-1")[1].includes(`print -u2 -r -- ${RUN_MARK}; $w astern define`));
  assert.equal(errorLine({ code: 1, stderr: `compinit: insecure directories\n${RUN_MARK}\nfnox: age key not found\n` }), "fnox: age key not found");
  assert.equal(errorLine({ code: 3, stderr: `${RUN_MARK}\n{"error":{"message":"already running"}}\n` }), "already running");
  assert.equal(errorLine({ code: 1, stderr: "gh: bad gateway\nmore" }), "gh: bad gateway");
  assert.equal(errorLine({ code: 7, stderr: "" }), "7");
});

test("definitions are polled less once they run long; a typed answer stays with its question", async () => {
  const { pollEvery, swapDraft } = await import("./logic.js");
  assert.deepEqual([pollEvery(0), pollEvery(119_000), pollEvery(121_000)], [3_000, 3_000, 15_000]);
  const drafts = {};
  assert.equal(swapDraft(drafts, "d-1", "kub", "d-2"), "");
  assert.equal(swapDraft(drafts, "d-2", "we", "d-1"), "kub");
  assert.equal(swapDraft(drafts, undefined, "kub", "d-2"), "we");
});

test("close: any other question waits on its closed task, a failed run too", async () => {
  const { queueOf } = await import("./logic.js");
  const decisions = [{ id: "d-1", task: "t-9", task_title: "Done one", key: "keep", state: "open", asked_at: 1 },
    { id: "d-2", task: "t-9", key: "repo", state: "open", asked_at: 1 }, { id: "d-3", task: "t-9", task_title: "Done one", key: "unknown", state: "open", asked_at: 2 }];
  const followups = [{ task: "t-9", name: "keep", state: "failed", at: 3 }, { task: "t-8", name: "close", state: "running", at: 1 }];
  const items = queueOf([], () => null, {}, [], [], decisions, followups);
  assert.deepEqual(items.map((x) => [x.kind, x.decision?.id ?? x.followup.name]), [["failed", "keep"], ["decision", "d-1"], ["decision", "d-3"]]);
  assert.deepEqual(items[1].task, { id: "t-9", title: "Done one", repos: [] });
});

test("close: the ticket is asked only when no one else holds it and no PR is open", async () => {
  const { ticketToClose, closeQuestion, isCloseQuestion } = await import("./logic.js");
  const task = { id: "t-1", jira: "AB-12", jira_links: [], branch: "ab-12-x" };
  const pr = (o) => ({ url: "u", title: "x", branch: "other", ...o });
  assert.deepEqual(ticketToClose(task, [task], [pr()]), { key: "AB-12" });
  assert.match(ticketToClose(task, [task, { id: "t-2", jira: "AB-12" }], []).why, /t-2/);
  assert.match(ticketToClose(task, [{ id: "t-3", jira: "CD-1", jira_links: ["AB-12"] }], []).why, /t-3/);
  for (const open of [pr({ title: "AB-12 fix" }), pr({ branch: "ab-12-x" })]) assert.match(ticketToClose(task, [], [open]).why, /open/);
  assert.deepEqual(ticketToClose({ id: "t-1" }, [], []), { why: "" });
  for (const jira of ["AB-12; rm -rf /", "ab-12", "--x"]) assert.equal(ticketToClose({ id: "t-1", jira }, [], []).key, undefined, jira);
  const d = { question: closeQuestion("AB-12"), options: ["yes", "no"], multi: false, body: "" };
  assert.ok(isCloseQuestion(d, "AB-12"));
  for (const o of [{ question: "Keep this?" }, { body: "no, really" }, { multi: true }, { options: ["yes"] }]) assert.ok(!isCloseQuestion({ ...d, ...o }, "AB-12"), JSON.stringify(o));
});

test("close: what an answer starts, once", async () => {
  const { actionsDue } = await import("./logic.js");
  const d = (id, key, o) => ({ id, key, task: "t-1", state: "answered", closed_at: 5, answer: ["yes"], answer_text: null, ...o });
  const all = [d("d-1", "close-ticket"), d("d-2", "close-ticket", { answer: ["no"] }), d("d-3", "close-ticket", { answer: null, answer_text: "yes" }),
    d("d-4", "keep", { answer: ["a", "b"] }), d("d-5", "keep", { state: "open", answer: null }), d("d-6", "keep", { state: "withdrawn", answer: null }),
    d("d-7", "repo"), d("d-8", "unknown")];
  const due = actionsDue(all, new Set());
  assert.deepEqual(due.map((x) => [x.claim, x.name, x.why]), [["d-1.5", "close-ticket", "d-1"], ["d-4.5", "keep", "d-4"]]);
  assert.deepEqual(actionsDue(all, new Set(["d-1.5", "d-4.5"])), []);
});

test("close: where a run stands, and what the button warns of", async () => {
  const { followupState, doneWarning, byAgent, chosen } = await import("./logic.js");
  assert.deepEqual([byAgent({ closed_by: "claude:ab" }), byAgent({ closed_by: "board" }), chosen({ answer: null, answer_text: "x" })], [true, false, ["x"]]);
  const f = { name: "keep", why: "d-1", at: 1000 };
  const run = (o) => [{ name: "keep", why: "d-1", started_at: 1001, state: "ended", exit_code: 0, summary: "HUB-OK", ...o }];
  const state = (o, now = 2000) => followupState(f, run(o), now);
  assert.deepEqual(state({}), { state: "ok" });
  assert.deepEqual(state({ state: "running" }), { state: "running" });
  for (const summary of ["Not connected.", "I cannot say HUB-OK", "HUB-OK not reached"]) assert.deepEqual(state({ summary }), { state: "failed", summary });
  assert.deepEqual(state({ exit_code: 2, summary: null }), { state: "failed", summary: "exit 2" });
  assert.deepEqual(state({ state: "interrupted", exit_code: null }), { state: "failed", summary: "Interrupted." });
  assert.deepEqual(state({ started_at: 999 }), { state: "starting" }, "an earlier run is not this one");
  assert.equal(state({ why: "d-2" }, 200_000).state, "failed");
  assert.deepEqual([doneWarning(0, true, false), doneWarning(1, true, true), doneWarning(0, false, null)], ["", "open PR, uncommitted", "PRs unknown, tree unchecked"]);
});

test("close: the runs' tools", async () => {
  const { closeFlags, actionFlags, mcpTools, KEEP_TOOLS } = await import("./logic.js");
  assert.deepEqual(mcpTools("Bash mcp__jira__getJiraIssue Bash(*) mcp__x__* Edit"), ["mcp__jira__getJiraIssue"]);
  assert.equal(mcpTools(KEEP_TOOLS).length, 2);
  const flags = closeFlags();
  const after = (f) => flags[flags.indexOf(f) + 1];
  assert.deepEqual([after("--tools"), after("--setting-sources"), after("--permission-mode"), after("--disallowedTools")], ["Read", "project,local", "dontAsk", "mcp__*"]);
  assert.ok(flags.includes("--strict-mcp-config") && !flags.includes("--allowedTools"));
  const settings = JSON.parse(after("--settings"));
  assert.ok(settings.permissions.blockReadsOutsideWorkingDirectories);
  assert.deepEqual(Object.keys(settings), ["permissions", "hooks"]);
  assert.match(settings.hooks.SessionStart[0].hooks[0].command, /ASTERN_TASK.*astern hook claude-code/);
  assert.deepEqual(actionFlags(["mcp__j__transition"]), ["--tools", "ToolSearch", "--setting-sources", "project,local", "--permission-mode", "dontAsk",
    "--disable-slash-commands", "--allowedTools", "mcp__j__transition"]);
});

// A keep or close-ticket run against stubs, on a Claude configuration with these servers and plugins.
async function actionRun(tools, user = "{}") {
  const { runArgs, keepPrompt } = await import("./logic.js");
  const { spawnSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = fs.mkdtempSync(`${tmpdir()}/hub-action-test-`);
  for (const d of ["tmp", "cfg"]) fs.mkdirSync(`${dir}/${d}`);
  if (user) fs.writeFileSync(`${dir}/cfg/.claude.json`, user);
  fs.writeFileSync(`${dir}/cfg/settings.json`, JSON.stringify({ permissions: { allow: ["mcp__other"] }, enabledPlugins: { "at.las@m": true, "at@m": true, "off@m": false } }));
  const stub = (name, body) => fs.writeFileSync(`${dir}/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub("astern", 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"');
  stub("fnox", 'shift 2; exec "$@"');
  stub("claude", `printf '%s\\0' "$@" > ${dir}/argv; cp mcp.json ${dir}; echo "$CLAUDE_CODE_DISABLE_CLAUDE_MDS" > ${dir}/mds; echo HUB-OK`);
  const args = runArgs({ id: "t-1", name: "keep", why: "d-1", prompt: keepPrompt("t-1", ["it's $(x)"], tools, "my notes"), tools });
  const r = spawnSync("zsh", ["-f", "-c", ...args.slice(1)], { encoding: "utf8", env: { HOME: dir, CLAUDE_CONFIG_DIR: `${dir}/cfg`, TMPDIR: `${dir}/tmp`, PATH: `${dir}:${process.env.PATH}` } });
  const read = (f) => (fs.existsSync(`${dir}/${f}`) ? fs.readFileSync(`${dir}/${f}`, "utf8") : "");
  const argv = read("argv").split("\0");
  const got = { code: r.status, out: r.stdout.trim(), err: r.stderr.trim(), argv, mds: read("mds").trim(), left: fs.readdirSync(`${dir}/tmp`),
    servers: Object.keys(JSON.parse(read("mcp.json") || "{}").mcpServers ?? {}), strict: argv.includes("--strict-mcp-config"),
    settings: JSON.parse(argv[argv.indexOf("--settings") + 1] || "{}") };
  fs.rmSync(dir, { recursive: true });
  return got;
}

test("close: a run that writes gets the servers of its tools, and none of my settings", async () => {
  const user = JSON.stringify({ mcpServers: { "my kb": { command: "x" }, other: { command: "y" } } });
  for (const [why, tools, servers, plugins, strict] of [
    ["my own server", ["mcp__my_kb__write", "mcp__my_kb__search"], ["my kb"], {}, true],
    ["a connector", ["mcp__claude_ai_Atlassian__transitionJiraIssue"], [], {}, false],
    ["a plugin", ["mcp__plugin_at_jira__transitionJiraIssue"], [], { "at@m": true }, false],
    ["both", ["mcp__my_kb__write", "mcp__claude_ai_X__y"], ["my kb"], {}, false],
    ["a plugin that is off", ["mcp__plugin_off_x__y"], [], {}, false],
  ]) {
    const got = await actionRun(tools, user);
    assert.deepEqual([got.code, got.out, got.servers, got.settings.enabledPlugins, got.strict, got.mds, got.left], [0, "HUB-OK", servers, plugins, strict, "1", []], `${why}: ${got.err}`);
    assert.deepEqual(Object.keys(got.settings), ["hooks", "enabledPlugins"], why);
    assert.deepEqual(got.argv.slice(got.argv.indexOf("--allowedTools") + 1, -1), tools, why);
    assert.ok(tools.every((t) => got.argv[1].includes(t)) && got.argv[1].includes("it's $(x)") && got.argv[1].includes('project "my notes"'), "the prompt names the tools and the project");
    assert.ok(got.argv[1].includes(`"select:${tools.join(",")}"`), "and how to load them");
  }
  assert.deepEqual([(await actionRun(["mcp__kb__x"], "")).code, (await actionRun(["mcp__kb__x"], "")).strict], [0, false], "no configuration file");
  const broken = await actionRun(["mcp__kb__x"], "{");
  assert.deepEqual([broken.code, broken.argv, broken.err.split("\n").at(-1)], [1, [""], "Your Claude configuration could not be read, so its MCP servers are unknown."]);
});

// The close run's script against stubs: `astern run` runs what follows `--`, `fnox` adds a secret.
async function closeRun(reply, { code = 0 } = {}) {
  const { closeArgs } = await import("./logic.js");
  const { spawnSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = fs.mkdtempSync(`${tmpdir()}/hub-close-test-`);
  const sid = "0123abcd-0000-4000-8000-000000000000";
  fs.mkdirSync(`${dir}/tmp`);
  fs.mkdirSync(`${dir}/.claude/projects/p`, { recursive: true });
  const line = (type, content, o) => JSON.stringify({ type, message: { content }, ...o });
  fs.writeFileSync(`${dir}/.claude/projects/p/${sid}.jsonl`, [line("user", "first prompt"), "not json", line("user", [{ type: "tool_result", content: "SECRET" }]),
    line("assistant", [{ type: "tool_use", input: "SECRET" }, { type: "text", text: "x".repeat(5000) }]), line("user", "skill text", { isMeta: true }),
    line("assistant", [{ type: "text", text: "last answer" }])].join("\n"));
  fs.writeFileSync(`${dir}/reply`, reply);
  const stub = (name, body) => fs.writeFileSync(`${dir}/${name}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub("astern", `case $1 in run) while [ "$1" != -- ]; do shift; done; shift; exec "$@";; show) echo '{"id":"t-1"}';; ask) shift; printf '%s\\0' "$@" > ${dir}/ask;; esac`);
  stub("gh", `echo "$3" >> ${dir}/gh.log; echo '{"url":"u"}'`);
  stub("fnox", `export GH_TOKEN=secret; shift 2; exec "$@"`);
  stub("claude", `env > ${dir}/env.log; printf '%s\\0' "$@" > ${dir}/argv; cp *.json transcript.txt ${dir}; cat ${dir}/reply; exit ${code}`);
  const env = { HOME: dir, TMPDIR: `${dir}/tmp`, PATH: `${dir}:${process.env.PATH}`, HC_TERMINAL_ID: "t1", HERDR_PANE_ID: "p", MY_SECRET: "1", ANTHROPIC_BASE_URL: "b", ASTERN_TASK: "t-1",
    MISE_GITHUB_TOKEN: "s", ANTHROPIC_FOUNDRY_API_KEY: "s", CLAUDE_Secret: "s", XDG_PASSWORD: "s", OTEL_EXPORTER_OTLP_HEADERS: "s",
    ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "k", CLAUDE_CODE_OAUTH_TOKEN: "k" };
  const args = closeArgs({ id: "t-1", why: "why; rm x", agent: "claude --model haiku", session: sid,
    prs: ["https://github.com/o/r/pull/1", "https://github.com/o/r/pull/1; rm x", "https://evil.example/o/r/pull/2", "--jq"] });
  const r = spawnSync("zsh", ["-f", "-c", ...args.slice(1)], { env, encoding: "utf8" });
  const read = (f) => (fs.existsSync(`${dir}/${f}`) ? fs.readFileSync(`${dir}/${f}`, "utf8") : null);
  const got = { code: r.status, out: r.stdout.trim().split("\n").at(-1), err: r.stderr.trim().split("\n").at(-1), ask: read("ask")?.split("\0").slice(0, -1),
    gh: read("gh.log"), env: read("env.log"), argv: read("argv")?.split("\0"), transcript: read("transcript.txt"), brief: read("brief.json"), left: fs.readdirSync(`${dir}/tmp`) };
  fs.rmSync(dir, { recursive: true });
  return got;
}

test("close: the run gathers the sources, gives the agent no secret, and asks what it replied", async () => {
  const got = await closeRun('```json\n["a", "-b \'quoted\' $(rm x)", "c"]\n```\n');
  assert.deepEqual([got.code, got.out], [0, "HUB-OK"], got.err);
  assert.deepEqual(got.ask, ["t-1", "Which lessons should be kept?", "--key", "keep", "--multi", "--option=a", "--option=-b 'quoted' $(rm x)", "--option=c"]);
  assert.equal(got.gh, "https://github.com/o/r/pull/1\n");
  assert.equal(got.brief, '{"id":"t-1"}\n');
  assert.ok(got.transcript.startsWith("[assistant] last answer") && got.transcript.trimEnd().endsWith("[user] first prompt"), "the end first");
  assert.ok(!got.transcript.includes("SECRET") && !got.transcript.includes("skill text") && got.transcript.length < 3000);
  assert.ok(!/GH_TOKEN|MY_SECRET|HC_|HERDR_/.test(got.env), got.env);
  assert.ok(/^ANTHROPIC_BASE_URL=b$/m.test(got.env) && /^ASTERN_TASK=t-1$/m.test(got.env));
  assert.ok(!/=s$/m.test(got.env), got.env);
  for (const kept of ["ANTHROPIC_API_KEY=k", "ANTHROPIC_AUTH_TOKEN=k", "CLAUDE_CODE_OAUTH_TOKEN=k", "CLAUDE_CODE_DISABLE_CLAUDE_MDS=1"]) assert.ok(got.env.split("\n").includes(kept), kept);
  assert.deepEqual(got.argv.slice(0, 3), ["--model", "haiku", "-p"]);
  assert.ok(got.argv.includes("--strict-mcp-config"));
  assert.deepEqual(got.left, [], "the folder goes");
});

const asked = (got) => got.ask?.filter((a) => a.startsWith("--option=")).map((a) => a.slice(9));

test("close: bad lessons are dropped, the good ones asked once each, at most 7", async () => {
  for (const [reply, lessons] of [
    ['Here are the lessons:\n```json\n["b", "a", "a", " a "]\n```', ["b", "a"]],
    ['Sure [see below]\n["a"]', undefined],
    [JSON.stringify(["a", "b\nc", "\u001b[2J", "x\u202ey", "x".repeat(201), "  ", 3, "tag\u{e0041}", "d 👩‍💻 co\u00adop"]), ["a", "d 👩‍💻 co\u00adop"]],
    [JSON.stringify(["transcript.txt (t-178): kube: x", "prs.json: y", "transcript.txt is a: z", "read brief.json: w"]), ["kube: x", "y", "z", "read brief.json: w"]],
    [JSON.stringify(["1", "2", "3", "4", "5", "6", "7", "8"]), ["1", "2", "3", "4", "5", "6", "7"]],
  ]) {
    const got = await closeRun(reply);
    assert.deepEqual(asked(got), lessons, `${reply} ${got.err}`);
  }
});

test("close: a reply with no usable lesson asks nothing and fails with its whole last line", async () => {
  for (const [reply, last] of [["sorry, no", "sorry, no"], ["first\nsorry, no\u001b[31m red", "sorry, no[31m red"], ['{"lessons":[]}', '{"lessons":[]}'],
    ['["a"] ["d"]', '["a"] ["d"]'], ['["\\u001b"]', '["\\u001b"]'], ["", ""]]) {
    const got = await closeRun(reply);
    assert.deepEqual([got.ask, got.code, got.err], [undefined, 1, `close: not the lessons: ${last}`.trim()], reply);
  }
  const none = await closeRun("[]");
  assert.deepEqual([none.code, none.out, none.ask], [0, "HUB-OK", undefined]);
  const failed = await closeRun('["a","b","c"]', { code: 2 });
  assert.deepEqual([failed.code, failed.ask, failed.err], [1, undefined, 'close: the agent failed (2): ["a","b","c"]']);
});

test("close: ids and session ids are checked before the shell sees them", async () => {
  const { closeArgs, runArgs } = await import("./logic.js");
  assert.deepEqual([closeArgs({ id: "t-1; x" }), runArgs({ id: "d-1", tools: [] })], [null, null]);
  assert.equal(closeArgs({ id: "t-1", session: "../../etc" })[6], "");
});

test("close: a linked pull request is the task's", () => {
  const t = fromAstern({ id: "t-1", title: "x", status: "in_progress", links: [{ kind: "pr", value: "https://github.com/o/r/pull/9" }] });
  assert.ok(isTaskPr(t, { title: "y", branch: "z", url: "https://github.com/o/r/pull/9" }));
  assert.ok(!isTaskPr(t, { title: "y", branch: "z", url: "https://github.com/o/r/pull/8" }));
});

test("routines: the task a pull request's run counts for", async () => {
  const { taskOfPr } = await import("./logic.js");
  const pr = { url: "u", title: "AB-1 fix", branch: "feat/x" };
  const t = (id, o) => ({ id, updated_at: 1, ...o });
  const link = t("t-1", { prLinks: ["u"] });
  const branch = t("t-2", { branch: "Feat/X" });
  const own = t("t-3", { jira: "AB-1", updated_at: 9 });
  const linked = t("t-4", { jira_links: ["AB-1"], updated_at: 9 });
  const of = (tasks, done) => taskOfPr({ tasks, done }, pr)?.id;
  assert.deepEqual([of([linked, own, branch, link]), of([linked, own, branch]), of([linked, own]), of([linked])], ["t-1", "t-2", "t-3", "t-4"]);
  assert.equal(of([own, t("t-5", { jira: "AB-1", updated_at: 10 }), t("t-12", { jira: "AB-1", updated_at: 10 })]), "t-12", "then the highest id");
  assert.equal(of([t("t-5", { jira: "AB-1", updated_at: 10 }), t("t-12", { jira: "AB-1", updated_at: 9 })]), "t-5", "the latest touched first");
  assert.deepEqual([of([linked], [link]), of([], [link]), of([], []), of([t("t-6", {})])], ["t-4", "t-1", undefined, undefined], "open before concluded");
});

// The routine's script through zsh. `stub` is astern's `run`; the routine appends what it sees to `ran`.
async function routine(stub, { run = "", name = "fix-ci", ev, astern, wait, kill, signal: sig = "SIGHUP", tools = {}, claudeDir } = {}) {
  const { routineArgs, withEvent } = await import("./logic.js");
  const { spawn } = await import("node:child_process");
  const fs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = fs.mkdtempSync(`${tmpdir()}/hub-routine-test-`);
  fs.mkdirSync(`${dir}/tmp`);
  const write = (file, body) => fs.writeFileSync(`${dir}/${file}`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  write("astern", `printf '%s\\0' "$@" >> ${dir}/argv; while [ "$1" != -- ]; do shift; done; shift; ${stub}`);
  for (const tool of ["hc", "gh", "claude", "herdr-app", "fnox"]) write(tool, `echo ${tool} >> ${dir}/reached; exit 99`);
  for (const [tool, body] of Object.entries(tools)) write(tool, body);
  const event = ev ?? { event: "ci-passed", task: "t-1", pr: { url: "u", repo: "kube", number: 12, branch: "b", title: "t" } };
  const cmd = withEvent(`print -r -- "$HUB_TASK_ID|$HUB_PR_TITLE" >> ${dir}/ran; ${run}`, event);
  const args = routineArgs({ astern: astern ?? `${dir}/astern`, claudeDir, id: event.task, name, why: `${event.event} ${event.pr.repo}#${event.pr.number}`, cmd });
  if (wait) args[3] = args[3].replace("repeat 200", `repeat ${wait}`);
  const env = { HOME: dir, ZDOTDIR: dir, TMPDIR: `${dir}/tmp`, PATH: `${dir}:${process.env.PATH}` };
  const p = spawn(args[0], args.slice(1), { env, cwd: dir, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (b) => (out += b));
  p.stderr.on("data", (b) => (out += b));
  const read = (f) => (fs.existsSync(`${dir}/${f}`) ? fs.readFileSync(`${dir}/${f}`, "utf8") : "");
  if (kill) {
    while (!read(kill)) await new Promise((r) => setTimeout(r, 20));
    process.kill(-p.pid, sig);
  }
  const [code, signal] = await new Promise((r) => p.on("close", (...a) => r(a)));
  const got = { code, signal, out, ran: read("ran").split("\n").filter(Boolean), argv: read("argv").split("\0").slice(0, -1), reached: read("reached"),
    left: fs.readdirSync(`${dir}/tmp`), args };
  fs.rmSync(dir, { recursive: true });
  return got;
}

test("routines: a task's pull request routine runs through astern, its values never read as shell text", async () => {
  const title = "it's $(touch /nope); `x`";
  const got = await routine('exec "$@"', { name: "-x; y\n\u202ez", run: "exit 7",
    ev: { event: "ci-passed", task: "t-1", pr: { url: "u", repo: "kube", number: 12, branch: "b", title } } });
  assert.deepEqual([got.code, got.ran], [7, [`t-1|${title}`]], got.out);
  assert.deepEqual(got.argv.slice(0, 8), ["run", "t-1", "--name=-x; y z", "--why=ci-passed kube#12", "--", "zsh", "-f", "-c"]);
  assert.deepEqual([got.reached, got.left], ["", []]);
});

test("routines: astern is told where my Claude settings are, which a bare zsh does not know", async () => {
  const told = async (claudeDir) => (await routine('echo "[$CLAUDE_CONFIG_DIR]"; exec "$@"', { claudeDir })).out.trim();
  assert.deepEqual([await told("/my config"), await told(undefined)], ["[/my config]", "[]"]);
});

test("routines: with no task, the command line is what it was", async () => {
  const got = await routine('exec "$@"', { ev: { event: "ci-passed", pr: { url: "u", repo: "kube", number: 12, branch: "b", title: "t" } } });
  assert.deepEqual([got.args.slice(0, 2), got.args.length, got.argv, got.ran], [["zsh", "-lic"], 3, [], ["|t"]]);
});

test("routines: an astern that does not start the command does not stop it, nor run it twice", async () => {
  for (const [why, stub, o] of [
    ["missing", "", { astern: "/nope/astern" }],
    ["old", "exit 2"],
    ["refused", "exit 3"],
    ["unknown task", "exit 4"],
    ["crashed", "kill -KILL $$"],
    ["claims success, ran nothing", "exit 0"],
    ["silent", "exec sleep 30", { wait: 5 }],
    ["gets to the command after it was given up on", `(sleep 1; "$@") >/dev/null 2>&1 & exec sleep 30`, { wait: 3, run: "sleep 2" }],
  ]) {
    const got = await routine(stub, { run: "exit 5", ...o, ...(o?.run && { run: `${o.run}; exit 5` }) });
    assert.deepEqual([got.code, got.ran, got.left], [5, ["t-1|t"], []], `${why}: ${got.out}`);
  }
});

test("routines: a command that ran is not run again, whatever it or astern exits with", async () => {
  for (const [why, stub, code] of [
    ["the routine's own 3", 'exec "$@"', 3],
    ["the routine's own 4", 'exec "$@"', 4],
    ["astern failed after", '"$@"; exit 1', 1],
    ["astern killed after", '"$@"; kill -KILL $$', null],
  ]) {
    const got = await routine(stub, { run: `exit ${code ?? 0}` });
    assert.deepEqual([got.ran.length, got.code], [1, code ?? 137], `${why}: ${got.out}`);
  }
});

test("routines: its temporary folder removed, by the routine or before anything started, it runs once", async () => {
  const rm = "command rm -rf $TMPDIR/hub-routine.*";
  for (const [why, stub, run] of [["by the routine", 'exec "$@"', rm], ["before astern gave up", 'command rm -rf "$TMPDIR"/hub-routine.*; exit 2', ""],
    ["before the command started", 'command rm -rf "$TMPDIR"/hub-routine.*; exec "$@"', ""],
    ["disk full as it starts", 'ln -sf /dev/full "$TMPDIR"/hub-routine.*/said; exec "$@"', ""]]) {
    const got = await routine(stub, { run });
    assert.equal(got.ran.length, 1, `${why}: ${got.out}`);
  }
});

test("routines: a shell that starts late, as astern dies, finds the command already taken", async () => {
  // `rm` is slow: the late shell comes while the folder is still there.
  const got = await routine('(sleep 1; "$@") >/dev/null 2>&1 & exit 1', { tools: { rm: 'sleep 2; exec /bin/rm "$@"' } });
  assert.equal(got.ran.length, 1, got.out);
});

// 2: what astern takes for the summary is the command's last line, not the shell's startup noise.
test("routines: a login shell's startup errors stay out of the output, the command's own do not", async () => {
  const stderr = async (run) => (await routine('exec "$@" 2>&1 >/dev/null', { run, tools: { ".zshrc": "print -u2 noise" } })).out.trim();
  assert.equal(await stderr("true"), "");
  assert.equal(await stderr("print -u2 bad; exit 3"), "bad");
});

test("routines: a stopped run is not started again", async () => {
  for (const [why, stub, kill, ran, signal] of [["running", 'exec "$@"', "ran", 1], ["astern still starting it", "exec sleep 30", "argv", 0],
    // astern catches a Ctrl-C and exits: only the trap says it was one.
    ["interrupted while astern starts it", "trap 'exit 130' INT; sleep 30", "argv", 0, "SIGINT"]]) {
    const got = await routine(stub, { run: "sleep 30", kill, signal });
    assert.equal(got.ran.length, ran, `${why}: ${got.out}`);
    assert.ok(got.code !== 0 || got.signal, why);
  }
});

const entry = (at, kind, data = {}, actor = "person", ended_at) => ({ at, actor, kind, data, ...(ended_at === undefined ? {} : { ended_at }) });

test("activity: newest first, runs of one name in a row as one, one line each", async () => {
  const { activity } = await import("./logic.js");
  const run = (at, why, exit_code, summary) => entry(at, "run", { name: "fix", why, exit_code, summary, state: exit_code == null ? "running" : "ended" }, "routine", exit_code == null ? null : at);
  const rows = activity([
    entry(1, "captured"), entry(2, "moved", { from: "captured", to: "ready" }), entry(3, "edited", { brief: "x" }),
    run(4, "ci-failed k#1", 0, "old"), run(6, "ci-passed k#1", 2, "no\u001b[2J\nway"),
    entry(8, "asked", { decision: "d-1", question: "Keep?" }), entry(9, "answered", { decision: "d-1", answer: ["a", "b"] }),
    run(10, "by hand", null),
  ]);
  assert.deepEqual(rows.map((r) => [r.title, r.times, r.state, r.detail]), [
    ["fix", 1, "running", "by hand"],
    ["Answered: a, b", undefined, undefined, "Keep?"], ["Asked", undefined, undefined, "Keep?"],
    ["fix", 2, "exit 2", "no [2J way"],
    ["captured → ready", undefined, undefined, ""], ["Captured", undefined, undefined, ""],
  ]);
  assert.equal(activity(Array.from({ length: 80 }, (_, i) => entry(i, "held", { reason: "r" }))).length, 80);
  assert.deepEqual(activity(null), []);
});

test("activity: a turn holds the wait after it; its tokens show when its cost is unknown, an unknown figure never", async () => {
  const { activity } = await import("./logic.js");
  const turn = (at, end, data) => entry(at, "turn", { session: "s", ...data }, "agent", end);
  const rows = activity([
    turn(0, 120_000, { started_by: "person", cost_usd: null, output_tokens: 3200, input_tokens: 40, cache_read_tokens: 144_960, tool_calls: 12, tool_errors: 2 }),
    entry(120_000, "wait", { session: "s", until: "board" }, "agent", 3_720_000),
    entry(3_700_000, "woken", { why: "CI red" }, "board"),
    turn(3_720_000, 3_750_000, { started_by: "board", cost_usd: 0.5, output_tokens: 9 }),
    turn(4_000_000, null, { session_running: true }),
    entry(4_000_001, "turn", { session: "r" }, "routine", 4_000_002),
    entry(4_100_000, "pull_request", { url: "https://github.com/o/k/pull/7", step: "merged" }, "github"),
  ], 4_300_000);
  assert.deepEqual(rows.map((r) => [r.title, r.state, r.detail]), [
    ["PR merged", undefined, "k#7"],
    ["Turn", "running", ""],
    ["Turn by the board", "<1m", "$0.50"],
    ["Woken by the board", undefined, "CI red"],
    ["Turn by me", "2m", "3.2k out · 145k in · 12 tool calls · 2 in error · waited 1h"],
  ]);
});

// One string per line: "#" work, "." wait, "=" run, a glyph, or a space, one character a column.
const drawn = (g) => g.lines.map((l) => l.cells.map((c) => c.glyph || { work: "#", wait: ".", run: "=" }[c.bar] || " ").join(""));
const MIN = 60_000, HOUR = 60 * MIN;

test("timeline: a column per point and per interval, one cell per line; a night is capped and says so", async () => {
  const { timeline } = await import("./logic.js");
  const g = timeline([
    entry(0, "captured"),
    entry(MIN, "turn", { session: "s" }, "agent", 16 * MIN),
    entry(16 * MIN, "wait", { session: "s" }, "agent", 14 * HOUR + 16 * MIN),
    entry(16 * MIN, "asked", {}, "agent"),
    entry(14 * HOUR + 16 * MIN, "turn", { session: "s", session_running: true }, "agent", null),
  ], 14 * HOUR + 17 * MIN);
  assert.deepEqual(drawn(g), ["+     ", "  #?.#", "      ", "      "]);
  assert.deepEqual(g.columns.map((c) => [c.px, c.label]), [[16, ""], [10, ""], [31, ""], [16, ""], [120, "14 h"], [10, ""]]);
});

test("timeline: close points keep their own places, a wake its mark; the last entries only", async () => {
  const { timeline } = await import("./logic.js");
  const g = timeline([entry(0, "captured"), entry(1, "woken", {}, "board"), entry(1, "asked", {}, "agent"), entry(2, "answered")], 3);
  assert.deepEqual(drawn(g), ["+   ◆", "  ↯?  ", "     ", "     "]);
  assert.deepEqual([g.columns[2].px, g.lines[1].cells[2].tone], [32, "woken"]);
  const long = timeline(Array.from({ length: 75 }, (_, i) => entry(i, "held")), 80);
  assert.deepEqual([long.earlier, long.lines[0].cells.filter((c) => c.glyph).length], [15, 60]);
});

test("timeline: an open run goes up to now; a turn left without end before another takes no time", async () => {
  const { timeline } = await import("./logic.js");
  const g = timeline([
    entry(0, "turn", { session: "s" }, "agent", null),
    entry(MIN, "turn", { session: "s" }, "agent", 2 * MIN),
    entry(3 * MIN, "run", { name: "fix" }, "routine", null),
  ], 4 * MIN);
  assert.deepEqual(drawn(g), ["     ", "# #  ", "    =", "     "]);
  // Interrupted: it stopped at a time nobody knows, not now.
  const dead = timeline([entry(0, "run", { name: "fix", state: "interrupted" }, "routine", null)], 60 * MIN);
  assert.equal(dead.columns.length, 1);
  // Nor is a turn whose session nobody sees running.
  const old = timeline([entry(0, "turn", { session: "s", session_running: false }, "agent", null)], 60 * MIN);
  assert.equal(old.columns.length, 1);
});

test("PRs match a task by a whole Jira key, in any case", () => {
  const holds = (title, branch = "") => isTaskPr({ jira: "AB-1" }, { title, branch });
  assert.deepEqual(["AB-12 x", "XAB-1 x", "AB-1 x", "[AB-1] x", "ab-1: x"].map((s) => holds(s)), [false, false, true, true, true]);
  assert.deepEqual(["feat/ab-1_x", "feat/ab-12", "xab-1"].map((b) => holds("y", b)), [true, false, false]);
});

test("activity: a typed answer is shown; a routine's run never hides the board's under its name", async () => {
  const { activity } = await import("./logic.js");
  assert.equal(activity([entry(1, "answered", { decision: "d-1", text: "another folder" })])[0].title, "Answered: another folder");
  const run = (at, why, exit_code) => entry(at, "run", { name: "close", why, exit_code }, "routine", exit_code == null ? null : at);
  const rows = activity([run(1, "closed from the board", 1), run(3, "ci-passed k#1"), run(4, "merged k#1")]);
  assert.deepEqual(rows.map((r) => [r.times, Boolean(r.failed)]), [[2, false], [1, true]]);
});

test("lessons' question: the newest 20, proposals and the typed one kept", async () => {
  const { keepOptions } = await import("./logic.js");
  const l = (n) => Array.from({ length: n }, (_, i) => ({ text: `l${i + 1}` }));
  const range = (a, b) => l(b).slice(a - 1).map((x) => x.text);
  assert.deepEqual(keepOptions(l(3)), range(1, 3));
  assert.deepEqual(keepOptions(l(23)), range(4, 23));
  // The close run's proposals stay; an older lesson typed again is still in.
  assert.deepEqual(keepOptions(l(1), ["p", "q"], "l1"), ["p", "q", "l1"]);
  assert.deepEqual(keepOptions(l(23), range(4, 23), "l1"), [...range(5, 23), "l1"]);
});

test("activity: a recorded lesson, and its removal", async () => {
  const { activity } = await import("./logic.js");
  const rows = activity([entry(1, "learned", { lesson: "l-001", text: "a\nb" }), entry(2, "unlearned", { lesson: "l-001" })]);
  assert.deepEqual(rows.map((r) => [r.type, r.title, r.detail]), [["lesson", "Lesson removed", "a b"], ["lesson", "a b", ""]]);
});

test("start: a branch name by rule, always one git takes", async () => {
  const { branchName } = await import("./logic.js");
  const { execFileSync } = await import("node:child_process");
  const names = [
    [{ id: "t-3", jira: "AB-12", title: "Éviter l'accès à l'API ✨ (v2)" }, "ab-12-eviter-l-acces-a-l-api-v2"],
    [{ id: "t-3", title: "🔥🔥" }, "t-3"],
    [{ id: "t-3", title: "" }, "t-3"],
    [{ id: "t-3", title: "--force; rm -rf ~ $(x)" }, "t-3-force-rm-rf-x"],
    [{ id: "t-3", jira: "-b x", title: "a..b.lock" }, "t-3-a-b-lock"],
  ];
  for (const [task, name] of names) assert.equal(branchName(task), name);
  const long = branchName({ id: "t-3", title: `${"word ".repeat(40)}` });
  assert.ok(long.length <= 60 && !long.endsWith("-"), long);
  for (const name of [...names.map((n) => n[1]), long]) execFileSync("git", ["check-ref-format", "--branch", name]);
});

test("start: the brief ends with one `## When done`, older ones replaced, the rest kept", async () => {
  const { withWhenDone } = await import("./logic.js");
  const fs = await import("node:fs");
  const skill = fs.readFileSync(new URL("../../../../../../agents/skills/hub/when-done.md", import.meta.url), "utf8");
  assert.match(skill, /^## When done\n[\s\S]*<id>/);
  const section = "## When done\nNew.";
  assert.equal(withWhenDone("## Goal\nx\n", section), "## Goal\nx\n\n## When done\nNew.\n");
  const old = "## Goal\nx\n\n## When done\nEdit tasks.yaml.\n### More\ny\n\n## Story context\nz";
  assert.equal(withWhenDone(old, section), "## Goal\nx\n\n## Story context\nz\n\n## When done\nNew.\n");
  const fenced = "## Goal\n```\n## When done\nan example\n```\nafter";
  assert.equal(withWhenDone(fenced, section), `${fenced}\n\n${section}\n`);
  assert.equal(withWhenDone(withWhenDone(old, section), section), withWhenDone(old, section));
});

// Runs a login shell's script for real: HOME is a temporary folder whose .zshrc stubs the commands.
async function login(args, zshrc, check) {
  const { spawnSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const home = fs.mkdtempSync(`${tmpdir()}/hub-start-test-`);
  try {
    fs.writeFileSync(`${home}/.zshrc`, zshrc);
    const r = spawnSync("zsh", args, { encoding: "utf8", cwd: home, env: { HOME: home, ZDOTDIR: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" } });
    await check(r, home, (f) => (fs.existsSync(`${home}/${f}`) ? fs.readFileSync(`${home}/${f}`, "utf8") : null));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// `wt-clone` makes a repository on main; `wt switch` a worktree, only with --create for a branch nowhere yet.
const WT = `wt-clone() { print -r -- "$1" >>$HOME/cloned; git init -q -b main $2 && git -C $2 -c user.name=t -c user.email=t@t commit -q --allow-empty -m x }
wt() {
  local b=$2 create
  [[ $2 == --create ]] && b=$3 create=-b
  local d=$HOME/trees/\${b//\\//-}
  [[ -d $d ]] || git worktree add -q \${=create:+-b $b} $d \${\${create:+HEAD}:-$b} >&2 || return 1
  print -r -- $d
}`;

test("start: the repo is cloned when missing, the worktree made or reused, and reported only when on the branch", async () => {
  const { treeArgs, treeOf } = await import("./logic.js");
  await login(treeArgs("web", "feat/x"), WT, async (r, home, read) => {
    assert.equal(r.status, 0, r.stderr);
    assert.equal(treeOf(r.stdout), `${home}/trees/feat-x`);
    assert.equal(read("cloned"), "git@github.com:doctolib/web.git\n");
    // Again: cloned and made already.
    const { spawnSync } = await import("node:child_process");
    const again = spawnSync("zsh", treeArgs("web", "feat/x"), { encoding: "utf8", env: { HOME: home, ZDOTDIR: home, PATH: process.env.PATH } });
    assert.equal(treeOf(again.stdout), `${home}/trees/feat-x`, again.stderr);
    assert.equal(read("cloned").split("\n").length, 2);
  });
});

test("start: a branch git refuses, a failed clone or a failed switch report no worktree", async () => {
  const { treeArgs, treeOf, errorLine } = await import("./logic.js");
  for (const [branch, zshrc, said] of [
    ["-b", WT, /Not a branch name/],
    ["a..b", WT, /Not a branch name/],
    ["$(touch pwned)", WT, /Not a branch name/],
    ["@{-1}", WT, /Not a branch name/],
    ["x", "wt-clone() { print -u2 'no access'; return 1 }", /Not cloned: no access/],
    ["x", `${WT}\nwt() { print -u2 'locked'; return 1 }`, /No worktree: locked/],
    ["x", `${WT}\nwt() { print -r -- $HOME }`, /No worktree on x/],
  ]) await login(treeArgs("web", branch), zshrc, (r, home, read) => {
    assert.notEqual(r.status, 0, branch);
    assert.equal(treeOf(r.stdout), undefined);
    assert.match(errorLine({ stderr: r.stderr, code: r.status }), said);
    assert.equal(read("pwned"), null);
  });
});

test("start: a failed clone leaves no empty folder, which would pass for a repo; one with files stays", async () => {
  const { treeArgs } = await import("./logic.js");
  const { existsSync } = await import("node:fs");
  for (const [more, left] of [["", false], ["touch $2/notes;", true]])
    await login(treeArgs("web", "x"), `wt-clone() { mkdir -p $2; ${more} print -u2 'no access'; return 1 }`, (r, home) => {
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /Not cloned: no access/);
      assert.equal(existsSync(`${home}/Doctolib/web`), left);
    });
});

test("start: the session runs under astern exec, the command split on spaces, the brief one last argument", async () => {
  const { sessionArgv } = await import("./logic.js");
  const stubs = `astern() { print -rl -- "$@" >$HOME/argv }\npath=()`;
  const brief = "do `x`; $(touch pwned) 'y'\n\n## When done";
  for (const [command, given, argv] of [
    ["", brief, ["exec", "t-1", "--", "claude", brief]],
    ["codex --model  o", "- a list", ["exec", "t-1", "--", "codex", "--model", "o", "\n- a list"]],
  ]) await login(sessionArgv("t-1", command, given).slice(1), stubs, (r, home, read) => {
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read("argv"), `${argv.join("\n")}\n`);
    assert.equal(read("pwned"), null);
  });
  // With fnox: the agent runs under it.
  await login(sessionArgv("t-1", "claude", "b").slice(1), `${stubs}\nhash fnox=/bin/true`, (r, home, read) => {
    assert.equal(read("argv"), "exec\nt-1\n--\nfnox\nexec\n--\nclaude\nb\n", r.stderr);
  });
  assert.equal(sessionArgv("--help", "", "b"), null);
});

test("drop: its question says what a yes does, and counts only for a dropped task", async () => {
  const { closeQuestion, dropQuestion, isCloseQuestion } = await import("./logic.js");
  const d = { question: dropQuestion("AB-1"), options: ["yes", "no"], multi: false, body: "" };
  assert.match(d.question, /dropped.*AB-1.*Done/);
  assert.ok(isCloseQuestion(d, "AB-1", "dropped"));
  assert.ok(!isCloseQuestion(d, "AB-1", "concluded"));
  assert.ok(!isCloseQuestion({ ...d, question: closeQuestion("AB-1") }, "AB-1", "dropped"));
});

test("pr steps: GitHub's dates; a merge's close is no step, a plain close is; red from the first failed check", () => {
  const at = (h) => `2026-12-01T${h}:00:00Z`;
  const answer = (events, checks) => ({ createdAt: at(10), timelineItems: { nodes: events },
    commits: { nodes: [{ commit: { statusCheckRollup: checks && { contexts: { nodes: checks } } } }] } });
  const steps = (...a) => prSteps("u", answer(...a)).map((f) => [f.step, new Date(f.at).getUTCHours()]);
  assert.deepEqual(steps([
    { __typename: "ReadyForReviewEvent", createdAt: at(11) },
    { __typename: "PullRequestReview", state: "COMMENTED", submittedAt: at(12) },
    { __typename: "PullRequestReview", state: "CHANGES_REQUESTED", submittedAt: at(13) },
    { __typename: "PullRequestReview", state: "APPROVED", submittedAt: at(14) },
    { __typename: "MergedEvent", createdAt: at(15) },
    { __typename: "ClosedEvent", createdAt: at(15) },
  ], [{ conclusion: "SUCCESS", completedAt: at(11) }, { conclusion: "FAILURE", completedAt: at(14) }, { state: "ERROR", createdAt: at(12) }]),
  [["opened", 10], ["ci_failed", 12], ["ready", 11], ["changes_requested", 13], ["approved", 14], ["merged", 15]]);
  assert.deepEqual(steps([{ __typename: "ClosedEvent", createdAt: at(16) }], null), [["opened", 10], ["closed", 16]]);
  // Closed, reopened, then merged, GitHub dating the merge's close one second later.
  assert.deepEqual(steps([{ __typename: "ClosedEvent", createdAt: at(12) }, { __typename: "MergedEvent", createdAt: at(15) },
    { __typename: "ClosedEvent", createdAt: at(15).replace("00Z", "01Z") }], null), [["opened", 10], ["closed", 12], ["merged", 15]]);
});
