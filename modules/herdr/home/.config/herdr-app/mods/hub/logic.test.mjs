// node --test mods/hub/logic.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { isTaskPr, columnOf, prActions, breaks, taskOfUrl, prState, parseOptions, parseDiff, reviewMessage } from "./logic.js";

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
