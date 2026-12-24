// Data and actions shared by every hub view. The rail copy (always shown) fetches and shares;
// the other copies only read shared("hub.data") and the live herdr state.
import { agents, terminals, spaces, panes, exec, home, run, shared, setShared, notify, readTextFile, writeTextFile, focused } from "herdr";
import { isTaskPr, withEvent, fromAstern, latestDone, queueOf, defineArgs, errorLine, editArgs, repoSteps, isOwned, keepTasks, foldersOf, NO_REPO,
  PR_URL, ticketToClose, closeQuestion, isCloseQuestion, actionsDue, followupState, doneWarning, mcpTools, KEEP_TOOLS,
  byAgent, chosen, wantsAction, keepPrompt, ticketPrompt, runArgs, closeArgs, routineArgs, isRoutineRun,
  PR_STEPS, prSteps, stepsDue,
  keepOptions, KEEP_QUESTION, MAX_OPTIONS, oneLine, JIRA_KEY, dropQuestion, isRepo, branchName, withWhenDone, treeArgs, treeOf,
  sessionArgv, startTicketPrompt, sessionAgent, turnOf } from "./logic.js";

export const SHOWN = ["captured", "ready", "in_progress", "on_hold"];

// The app's programs get a bare PATH: mise's tools are looked up in an interactive zsh
// (where mise is activated) and shared with every copy as absolute paths. The app keeps them on disk.
// With them, the CLAUDE_CONFIG_DIR of that shell: astern looks there for the hook that measures a run's cost.
export const bin = (name) => shared("hub.bin")?.[name] ?? name;
async function resolveBins() {
  const r = await exec("zsh", ["-lic", 'for b in astern yq gh hc git wt herdr-app; do print -r -- "$b=$(whence -p $b)"; done; print -r -- "CLAUDE_CONFIG_DIR=$CLAUDE_CONFIG_DIR"'], { timeout: 20_000 });
  // A shell that failed or was cut found nothing: the paths known so far stay.
  if (r.code === 0) setShared("hub.bin", Object.fromEntries(r.stdout.split("\n").map((l) => l.split("=")).filter(([k, v]) => k && v)));
}

// Looked up at each start, again after astern fails and every 5 minutes: the paths hold a version, which an update
// leaves behind, and the old astern may go on working.
// Not in `shared`: the app keeps that on disk, so an old lookup would pass for this start's.
const BINS_MS = 5 * 60_000;
let bins = null, binsAt = 0;
export const freshBins = () => {
  if (!bins || Date.now() - binsAt > BINS_MS) {
    binsAt = Date.now();
    bins = resolveBins().catch(() => {});
  }
  return bins;
};

export async function sh(cmd, args, opts = {}) {
  if (cmd === "astern") await freshBins();
  return exec(bin(cmd), args, { timeout: 30_000, ...opts });
}
async function json(cmd, args) {
  const r = await sh(cmd, args);
  if (r.code !== 0) throw new Error(`${cmd}: ${errorLine(r)}`);
  return JSON.parse(r.stdout);
}

const PR = `number title url isDraft headRefName updatedAt additions deletions repository { nameWithOwner }`;
const query = (weekAgo) => `{
  open: search(query: "is:pr is:open author:@me archived:false", type: ISSUE, first: 100) { nodes { ... on PullRequest { ${PR}
    reviewDecision mergeable mergeQueueEntry { position state } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } reviewThreads(first: 100) { nodes { isResolved } } } } }
  merged: search(query: "is:pr is:merged author:@me sort:updated-desc", type: ISSUE, first: 60) { nodes { ... on PullRequest { ${PR} mergedAt } } }
  closed: search(query: "is:pr is:closed is:unmerged author:@me sort:updated-desc", type: ISSUE, first: 30) { nodes { ... on PullRequest { ${PR} } } }
  week: search(query: "is:pr is:merged author:@me merged:>=${weekAgo}", type: ISSUE, first: 1) { issueCount }
  reviews: search(query: "is:pr is:open review-requested:@me archived:false sort:updated-desc", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PR}
    author { login __typename } } } }
  direct: search(query: "is:pr is:open user-review-requested:@me archived:false", type: ISSUE, first: 50) { nodes { ... on PullRequest { url } } }
}`;
const repoOf = (pr) => pr.repository.nameWithOwner.replace(/^doctolib\//, "");
const base = (pr) => ({ number: pr.number, title: pr.title, url: pr.url, repo: repoOf(pr), isDraft: pr.isDraft, branch: pr.headRefName,
  updated: Date.parse(pr.updatedAt), add: pr.additions, del: pr.deletions });

const OLD_ASTERN = "astern 0.0.4 is needed for definitions and questions: mise bootstrap";

// `list` gives no brief: the ones the board shows are read with `show`, once per change.
const briefs = new Map();
async function addBrief(t) {
  const key = `${t.id}@${t.updated_at}`;
  if (!briefs.has(key)) {
    const shown = await json("astern", ["show", t.id, "--json"]).catch(() => null);
    if (shown) briefs.set(key, shown.brief);
  }
  t.brief = briefs.get(key);
}

// The tasks and their questions, from the astern CLI; astern: false and why when it is missing or fails.
async function fetchTasks() {
  const tasksAt = Date.now();
  try {
    const [list, asked] = await Promise.all([json("astern", ["list", "--all", "--json"]), sh("astern", ["decisions", "--json"])]);
    await Promise.all(list.filter((t) => t.status === "captured" && t.definition?.state === "done").map(addBrief));
    const all = list.map(fromAstern);
    // Exit 2, a usage error: an astern with no `decisions`. Another failure: unknown, so nothing is asked from it.
    const old = asked.code === 2;
    // How many lessons each task holds; no entry with an astern older than 0.0.6.
    const lessons = Object.fromEntries(list.filter((t) => t.lessons !== undefined).map((t) => [t.id, t.lessons]));
    return { lessons, tasks: all.filter((t) => SHOWN.includes(t.status)), done: latestDone(all),
      closed: all.filter((t) => !SHOWN.includes(t.status)).map((t) => t.id), decisions: asked.code === 0 ? JSON.parse(asked.stdout) : null,
      astern: true, old, notice: old ? OLD_ASTERN : null, tasksAt };
  } catch (e) {
    bins = null;
    return { lessons: {}, tasks: [], done: [], closed: [], decisions: null, astern: false, old: false, tasksAt,
      notice: `Tasks unavailable (${String(e.message ?? e)}). Is astern installed? mise bootstrap` };
  }
}

export async function fetchData() {
  await freshBins();
  const errors = [];
  const settle = (p, empty) => p.catch((e) => (errors.push(String(e.message ?? e)), empty));
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const [hubTasks, gh, routines] = await Promise.all([
    fetchTasks(),
    settle(json("gh", ["api", "graphql", "-f", `query=${query(weekAgo)}`]), null),
    settle(readTextFile(ROUTINES).then((t) => (t?.trim() ? json("yq", ["-o", "json", ROUTINES]) : [])), []),
  ]);
  const g = gh?.data;
  const direct = new Set((g?.direct.nodes ?? []).map((pr) => pr.url));
  return {
    ...hubTasks,
    mine: (g?.open.nodes ?? []).map((pr) => ({ ...base(pr), ci: pr.commits.nodes[0]?.commit.statusCheckRollup?.state,
      review: pr.reviewDecision ?? undefined, isConflicting: pr.mergeable === "CONFLICTING",
      // Unresolved review threads (people, the review bot): they block the merge until resolved.
      threads: (pr.reviewThreads?.nodes ?? []).filter((t) => !t.isResolved).length,
      queue: pr.mergeQueueEntry ?? undefined })),
    merged: (g?.merged.nodes ?? []).map((pr) => ({ ...base(pr), mergedAt: Date.parse(pr.mergedAt) })),
    unmerged: (g?.closed?.nodes ?? []).map(base),
    week: g?.week.issueCount ?? 0,
    reviews: (g?.reviews.nodes ?? []).map((pr) => ({ ...base(pr), author: pr.author?.login, bot: pr.author?.__typename === "Bot",
      direct: direct.has(pr.url) })),
    routines: (Array.isArray(routines) ? routines : []).filter((r) => r?.name && r?.run),
    gh: Boolean(g),
    errors,
    at: Date.now(),
  };
}

export const data = () => shared("hub.data");
export const open = (url) => exec("open", [url]);
export const ask = (address) => terminals().find((t) => t.address === address)?.labels?.["hub.ask"];
// A task's agent: the first Claude in its space (legacy TUI tasks have none here).
export const agentOf = (t) => t?.herdr && agents().find((a) => a.space === t.herdr && a.app === "claude-code");
export const taskOfSpace = (space) => data()?.tasks.find((t) => t.herdr && t.herdr === space);
// Each agent's git branch, from the folder its program works in (hc get → foreground.cwd): an agent started at a
// bare repo's root works in a worktree its pane doesn't show. { address: branch }, read by the rail each refresh.
export async function readAgentBranches() {
  const out = {};
  await Promise.all(agents().map(async (a) => {
    const g = await sh("hc", ["get", a.address, "--json"]).catch(() => null);
    let cwd = null;
    try { const j = JSON.parse(g.stdout); cwd = j.foreground?.cwd ?? j.cwd; } catch {}
    if (!cwd) return;
    const b = await sh("git", ["-C", cwd, "branch", "--show-current"]).catch(() => null);
    if (b?.code === 0 && b.stdout.trim()) out[a.address] = b.stdout.trim();
  }));
  return out;
}

// The agent on one of my PRs: its hub task's agent, else any agent working on the PR's branch (one that opened it,
// with or without a hub task). It is the one to fix the PR when it breaks.
export function agentForPr(pr, d = data()) {
  const a = agentOf(d?.tasks?.find((t) => isTaskPr(t, pr)));
  if (a) return a;
  const branch = pr.branch?.toLowerCase();
  if (!branch) return null;
  const on = (x) => (d?.agentBranches?.[x.address] ?? panes().find((p) => p.terminal === x.address)?.branch)?.toLowerCase() === branch;
  return agents().find(on) ?? null;
}
export const prsOf = (t, d = data()) => (t ? (d?.mine ?? []).filter((pr) => isTaskPr(t, pr)) : []);
// When the agent's tab last changed state.
export function changedAt(a) {
  for (const s of spaces()) for (const tab of s.tabs) if (tab.id === a.tab) return tab.changed_at ?? null;
  return null;
}

// The live board sessions, as agents. One made a tab (peek's "keep") is in a space, so already in agents().
export function boardSessions() {
  const inSpaces = new Set(agents().map((a) => a.address));
  const dismissed = shared("hub.dismissed") ?? {};
  return terminals().map((t) => sessionAgent(t, dismissed)).filter((a) => a && !inSpaces.has(a.address));
}
// Every agent that can wait on me: those of the spaces, and the board sessions.
export const allAgents = () => [...agents(), ...boardSessions()];

// The terminals of the session a question's author names; null when no agent asked. The one place that knows how a
// harness marks its sessions: another one is a case here.
export function authorTerminals(author) {
  const id = /^claude:(.+)$/.exec(author ?? "")?.[1];
  return id ? terminals().filter((t) => t.labels?.["claude.session"] === id).map((t) => t.address) : null;
}
// The live agent to answer: the author's own session, else the task's agent.
function authorAgent(author, task) {
  const own = authorTerminals(author);
  return own && (allAgents().find((a) => own.includes(a.address)) ?? agentOf(task));
}

// What waits on me (logic.queueOf): agents blocked, stuck, asking or done unseen, and my PRs ready to merge.
// An agent's question carries its live agent as `asker`, for the counters and ⌘J.
export function queue(d = data()) {
  const decisions = d?.decisions ?? [];
  const asking = new Set(decisions.filter((x) => x.state === "open").flatMap((x) => authorTerminals(x.author) ?? []));
  const items = queueOf(allAgents(), ask, shared("hub.dismissed") ?? {}, d?.mine ?? [], d?.tasks ?? [], decisions, followups(), asking);
  return items.map((x) => (x.decision ? { ...x, asker: authorAgent(x.decision.author, x.task) } : x));
}
// The urgent part: agents blocked on a permission, stuck, or whose turn ended on a question.
export const needs = () => queue().filter((x) => ["blocked", "stuck", "ask"].includes(x.kind)).map((x) => x.agent);
// What an agent said when its turn ended, written by the Stop hook (herdr-turn.sh).
export const handoffFile = (address) => `${home()}/.hub/handoffs/${address}.md`;
export const dismiss = (a) => setShared("hub.dismissed", { ...(shared("hub.dismissed") ?? {}), [a.address]: a.seq });

// An astern without `record` (before 0.0.10) is a usage error: nothing more is asked of it until an update moves it.
let noRecord = null;
const canRecord = () => noRecord !== bin("astern");
async function record(task, facts) {
  await freshBins();
  const astern = bin("astern");
  if (noRecord === astern) return 2;
  const r = await sh("zsh", ["-fc", 'print -rn -- "$3" | $1 record $2', "zsh", astern, task, JSON.stringify(facts)]);
  if (r.code === 2) noRecord = astern;
  return r.code;
}

// `wake`, { task, why }: the board's own message, recorded on the task. Dated just before it is typed, and not
// awaited, so that a slow or failing astern never holds the message back.
export async function say(terminal, text, wake) {
  if (wake?.task) {
    const session = terminals().find((t) => t.address === terminal)?.labels?.["claude.session"] ?? null;
    record(wake.task, { fact: "wake", session, by: "board", why: wake.why, at: Date.now() }).catch(() => {});
  }
  const r = await sh("hc", ["send", terminal, text]);
  if (r.code !== 0) notify({ title: `hub: send to ${terminal} failed`, body: r.stderr.trim(), level: "error" });
}
export const press = (terminal, keys) => sh("hc", ["keys", terminal, ...keys]);

// The steps of the tasks' PRs that changed, a few per refresh. What was done while the board was closed comes with
// GitHub's dates, and astern keeps a step sent again once.
const STEPS_PER_REFRESH = 5;
let stepping = false;
export async function recordSteps(d) {
  if (stepping || !d.gh || !d.astern || !canRecord()) return;
  stepping = true;
  try {
    for (const { url, task, key } of stepsDue(d, shared("hub.recorded") ?? {}).slice(0, STEPS_PER_REFRESH)) {
      const pr = (await json("gh", ["api", "graphql", "-f", `query=${PR_STEPS}`, "-f", `url=${url}`]).catch(() => null))?.data?.resource;
      if (!pr) continue;
      const code = await record(task, prSteps(url, pr)).catch(() => null);
      if (code === 2) return;
      // 3: refused for what it holds, which would be the same next time.
      if (code === 0 || code === 3) setShared("hub.recorded", { ...shared("hub.recorded"), [url]: key });
    }
  } finally {
    stepping = false;
  }
}

// ---- Tasks the board writes itself: added with no agent, then defined in the background (`astern define`). ----
async function loadTasks() {
  const t = await fetchTasks();
  const d = data();
  if (d) setShared("hub.data", keepTasks(d, { ...d, ...t }));
  return t;
}
export async function reloadTasks() {
  const t = await loadTasks();
  await settleRepos();
  await settleDecisions();
  return t;
}

const failed = (title, r) => notify({ title, body: errorLine(r).slice(0, 200), level: "error" });
const astern = async (...args) => {
  const r = await sh("astern", args).catch((e) => ({ code: 127, stderr: String(e.message ?? e) }));
  if (r.code !== 0) bins = null;
  return r;
};

// Answers given in the app are mine, even when it was launched from a Claude session.
const BY_ME = "--author=board";

// False when the text was not captured, so that the field gets it back.
export async function addTask(text) {
  const r = await astern("add", "--json", "--", text);
  if (r.code !== 0) {
    failed("Task not added", r);
    return false;
  }
  const { created, task } = JSON.parse(r.stdout);
  if (!created) notify({ title: `Already held by ${task.id} (${task.status})`, body: task.title });
  else if ((await reloadTasks()).old) notify({ title: `${task.id} added`, body: OLD_ASTERN, level: "warning" });
  else define(task.id);
  return true;
}

// A key of state.yaml; "" without it. A file that is there but cannot be read is said.
async function setting(key) {
  const file = `${home()}/.hub/state.yaml`;
  const r = await sh("yq", ["-r", `.${key} // ""`, file]).catch((e) => ({ code: 1, stderr: String(e.message ?? e) }));
  if (r.code === 0) return r.stdout.trim();
  if ((await sh("test", ["-e", file]).catch(() => null))?.code === 0)
    notify({ title: `hub: state.yaml not read, ${key} ignored`, body: errorLine(r).slice(0, 200), level: "warning" });
  return "";
}

export async function define(id) {
  const args = defineArgs(id, (await setting("define_claude")) || (await setting("agent")));
  if (!args) return;
  // The agent starts where astern is run from: my home, not wherever the app is.
  const r = await sh("zsh", args, { cwd: home(), timeout: 60_000 }).catch((e) => ({ code: 1, stderr: String(e.message ?? e) }));
  if (r.code !== 0) failed(`${id}: definition not started`, r);
  await reloadTasks();
}

// Read when asked: the board's own list has no brief for a task still to define. Unknown counts as one.
export const hasBrief = (id) => json("astern", ["show", id, "--json"]).then((t) => Boolean(t.brief?.trim()), () => true);

export async function moveReady(id, { start = false } = {}) {
  const r = await astern("move", id, "ready");
  if (r.code !== 0) return failed(`${id} not moved`, r);
  await reloadTasks();
  if (start) await startTask(id);
}

// ---- Starting and dropping a task (README, "Starting a task") ----
const STARTED = "started from the board";
// Longer than a start can take (its clone is cut at 10 minutes): past it, the app quit on the way.
const START_LOST_MS = 15 * 60_000;
export const isStarting = (id) => followups().some((f) => f.task === id && f.name === "start" && f.state !== "failed");

const must = async (running) => {
  const r = await running;
  if (r.code !== 0) throw new Error(errorLine(r));
  return r;
};

// The task read afresh, or null when it is not `ready` any more.
async function readyTask(f) {
  const shown = await json("astern", ["show", f.task, "--json"]);
  const task = { ...fromAstern(shown), links: shown.links ?? [] };
  if (task.status !== "ready") {
    forget(f);
    notify({ title: `${f.task} not started`, body: `It is ${task.status}, not ready.`, level: "warning" });
    return null;
  }
  if (!task.brief?.trim()) throw new Error("It has no brief.");
  return task;
}

// Where a session with no repo runs: Claude Code asks to trust my home at each session, any other folder once.
async function workFolder() {
  const dir = `${home()}/.hub/work`;
  await must(sh("mkdir", ["-p", dir]));
  return dir;
}

// Space, links and status: all three or none.
async function openSpace(task, { folder, brief, branch }) {
  const argv = sessionArgv(task.id, await setting("start_claude"), brief);
  const made = await must(sh("herdr-app", ["do", "space.new", JSON.stringify({ name: `${task.id} ${oneLine(task.title)}`, folder, argv, focus: false })]));
  const { space } = JSON.parse(made.stdout);
  if (!space) throw new Error("space.new gave no space");
  const old = task.links.filter((l) => l.kind === "session" && l.value.startsWith("herdr:")).map((l) => `session:${l.value}`);
  const added = [`session:herdr:${space}`, ...(branch && !task.branch ? [`branch:${branch}`] : [])];
  const links = (flag, values) => values.flatMap((v) => [flag, v]);
  let linked = false;
  try {
    await must(astern("update", task.id, ...links("--link", added), ...links("--unlink", old)));
    linked = true;
    await must(astern("move", task.id, "in_progress"));
  } catch (e) {
    const left = [];
    if (linked && (await astern("update", task.id, ...links("--unlink", added), ...links("--link", old))).code !== 0) left.push(`${added.join(" ")} still linked`);
    const closed = await sh("herdr-app", ["do", "space.close", JSON.stringify({ id: space, confirmed: true })]).catch(() => null);
    if (closed?.code !== 0) left.push(`space ${space} still open`);
    throw new Error([e.message, ...left].join("; "));
  }
}

// The board's Start, with no agent in between. A failure leaves the task `ready` and a row in the Queue to run again.
export async function startTask(id) {
  // An astern too old for the board to do it: the hub session, as before.
  if (data()?.old) return hub(`/hub start ${id}`);
  // Set before anything is awaited: a second click finds it.
  if (isStarting(id)) return;
  const f = follow({ task: id, name: "start", why: STARTED });
  let jira;
  try {
    await freshBins();
    let task = await readyTask(f);
    if (!task) return;
    const [repo] = task.repos;
    let folder, branch;
    if (repo) {
      if (!isRepo(repo)) throw new Error(`Not a folder of ~/Doctolib: ${repo}`);
      branch = task.branch ?? branchName(task);
      const r = await must(sh("zsh", treeArgs(repo, branch), { cwd: home(), timeout: 600_000 }));
      folder = treeOf(r.stdout);
      if (!folder) throw new Error("The worktree was not reported.");
      // A clone takes minutes: the task may have moved on.
      if (!(task = await readyTask(f))) return;
    } else folder = await workFolder();
    const section = await readTextFile(`${home()}/.agents/skills/hub/when-done.md`).catch(() => null);
    if (!section?.trim()) throw new Error("The hub skill's when-done.md is not there: mise run skills.");
    const brief = withWhenDone(task.brief, section.replaceAll("<id>", id));
    if (brief.trim() !== task.brief.trim())
      await must(sh("zsh", ["-fc", 'print -rn -- "$3" | $1 update $2 --brief-file -', "zsh", bin("astern"), id, brief]));
    await openSpace(task, { folder, brief, branch });
    jira = task.jira;
    forget(f);
  } catch (e) {
    const summary = String(e.message ?? e).slice(0, 200);
    patch(f, { state: "failed", summary });
    return notify({ title: `${id} not started`, body: summary, level: "error" });
  }
  await reloadTasks();
  if (JIRA_KEY.test(jira ?? "")) await startRun({ task: id, name: "start-ticket", why: STARTED });
}

// The board's Drop: dropped at once, then the ticket asked as after Done.
export async function dropTask(t, reason = "") {
  if (data()?.old) return hub(`/hub drop ${t.id}`);
  const why = oneLine(reason);
  setUnasked((l) => [...l.filter((x) => x !== t.id), t.id]);
  const moved = await astern("move", t.id, "dropped", ...(why ? [`--reason=${why}`] : []));
  if (moved.code !== 0) {
    setUnasked((l) => l.filter((x) => x !== t.id));
    return failed(`${t.id} not dropped`, moved);
  }
  followups().filter((f) => f.task === t.id && f.name === "start").forEach(forget);
  await loadTasks();
  await settleAsks();
}

export function editBrief(id) {
  const args = editArgs(id);
  if (!args) return;
  show(null);
  run("terminal.open", { argv: ["zsh", ...args], place: "tab" });
}

const repoFolders = async () => foldersOf((await sh("ls", ["-1pL", `${home()}/Doctolib`]).catch(() => null))?.stdout ?? "");

// Answers a task's repo question, only with a folder that exists (or none); the answer is then linked (settleRepos).
export async function answerRepo(decision, answer, { free = false } = {}) {
  if (answer !== NO_REPO && !(await repoFolders()).includes(answer)) {
    notify({ title: "Not a folder of ~/Doctolib", body: answer.slice(0, 100), level: "warning" });
    return false;
  }
  if ((await loadTasks()).closed.includes(decision.task)) {
    notify({ title: `${decision.task} is closed`, body: "No repo linked.", level: "warning" });
    await settleRepos();
    return false;
  }
  const r = await astern("answer", decision.id, BY_ME, ...(free ? [`--text=${answer}`] : ["--", answer]));
  if (r.code !== 0) failed(`${decision.task}: not answered`, r);
  await reloadTasks();
  return r.code === 0;
}

// Asks for a missing repo, links the answer (given here or with `astern answer`) and withdraws a moot question
// (logic.repoSteps). No agent.
export async function settleRepos() {
  const d = data();
  const asked = d?.decisions?.filter((x) => x.key === "repo");
  if (!d?.astern || d.old || !asked || !(d.tasks.some((t) => !t.repos.length || t.repos.some(isOwned)) || asked.some((x) => x.state === "open"))) return;
  const steps = repoSteps(d.tasks, asked, await repoFolders(), d.closed);
  let renamed = false;
  for (const s of steps) {
    const r = s.withdraw ? await astern("withdraw", s.withdraw)
      : s.drop ? await astern("update", s.id, ...s.add.map((r) => `--repo=${r}`), ...s.drop.map((r) => `--remove-repo=${r}`))
      : s.repo ? await astern("update", s.id, "--repo", s.repo)
      : await astern("ask", s.id, "Which repo is this task in?", "--key", "repo", "--text", ...[...s.options, NO_REPO].map((o) => `--option=${o}`));
    if (r.code !== 0) failed(s.withdraw ? `${s.withdraw}: not withdrawn` : `${s.id}: repo ${s.drop ? "not corrected" : s.repo ? "not linked" : "not asked"}`, r);
    else renamed ||= Boolean(s.drop);
  }
  if (steps.length) await loadTasks();
  // A task left with no repo is asked at once.
  if (renamed) await settleRepos();
}

// ---- Closing a task (README, "Closing a task"): concluded and its space closed at once, then background runs. ----
export const followups = () => shared("hub.followups") ?? [];
const setFollowups = (f) => setShared("hub.followups", f(followups()));
const same = (x, f) => x.task === f.task && x.name === f.name && x.why === f.why;
export const forget = (f) => setFollowups((l) => l.filter((x) => !same(x, f)));
const patch = (f, p) => setFollowups((l) => l.map((x) => (same(x, f) && x.at === f.at ? { ...x, ...p } : x)));

const gone = (url) => Object.assign(new Error(`the linked ${url} cannot be read`), { gone: true });

// The task's linked PRs that are open and not among `known`, each looked up by its URL. Throws when one's state
// cannot be told.
async function linkedOpenPrs(links, known) {
  const out = [];
  for (const url of links.filter((u) => !known.some((p) => p.url === u))) {
    if (!PR_URL.test(url)) throw gone(url);
    const p = await json("gh", ["pr", "view", url, "--json", "state,title,headRefName"]).catch((e) => {
      // Deleted or not visible to me: waiting would not change it.
      throw /Could not resolve to a/.test(e.message) ? gone(url) : e;
    });
    if (p.state === "OPEN") out.push({ url, title: p.title, branch: p.headRefName });
    else if (p.state !== "MERGED" && p.state !== "CLOSED") throw new Error(`the state of ${url} cannot be told`);
  }
  return out;
}

// What the Done button says before its second click: an open PR, uncommitted work in the task's worktree.
export async function closeWarning(t) {
  const d = data();
  let open = prsOf(t, d).length;
  let known = d?.gh !== false;
  if (!open) await linkedOpenPrs(t.prLinks ?? [], d?.merged ?? []).then((l) => (open = l.length), () => (known = false));
  let dirty = false;
  let unread = false;
  const a = agentOf(t);
  const g = a && (await sh("hc", ["get", a.address, "--json"]).then((r) => JSON.parse(r.stdout)).catch(() => null));
  const cwd = g?.foreground?.cwd ?? g?.cwd;
  unread = Boolean(a) && !cwd;
  for (const dir of cwd ? [cwd] : t.repos.map((r) => `${home()}/Doctolib/${r}`)) {
    const tree = await worktreeOf(dir, [t.branch]).catch(() => null);
    const s = tree && (await sh("git", ["-C", tree, "status", "--porcelain"]).catch(() => null));
    if (s?.code === 0) dirty ||= Boolean(s.stdout.trim());
    else unread ||= Boolean(t.repos.length || t.branch);
  }
  return doneWarning(open, known, dirty || (unread ? null : false));
}

export async function closeTask(t) {
  // An astern with no runs or questions: the hub session closes it, as before.
  if (data()?.old) return hub(`/hub done ${t.id}`);
  await freshBins();
  // Read before the space goes: its terminal holds the session id.
  const a = agentOf(t);
  const session = a && terminals().find((x) => x.address === a.address)?.labels?.["claude.session"];
  const prs = [...prsOf(t), ...(data()?.merged ?? []).filter((pr) => isTaskPr(t, pr))].map((pr) => pr.url);
  // Recorded before the move: should the app quit, they still show and can be run.
  const f = follow({ task: t.id, name: "close", why: "closed from the board", session, pending: true,
    prs: [...new Set([...prs, ...(t.refs ?? []).filter((u) => PR_URL.test(u))])] });
  setUnasked((l) => [...l.filter((x) => x !== t.id), t.id]);
  const moved = await astern("move", t.id, "concluded");
  if (moved.code !== 0) {
    forget(f);
    setUnasked((l) => l.filter((x) => x !== t.id));
    return failed(`${t.id} not closed`, moved);
  }
  if (t.herdr) {
    const r = await sh("herdr-app", ["do", "space.close", JSON.stringify({ id: t.herdr, confirmed: true })])
      .catch((e) => ({ code: 127, stderr: String(e.message ?? e) }));
    if (r.code !== 0) failed(`${t.id} is concluded, but its space did not close`, r);
  }
  await loadTasks();
  await propose(f);
  await settleAsks();
}

// A `pending` follow-up is a question still to settle, retried at every refresh until astern has it. After Done: the
// task's lessons to tick, else (none, or an astern with no `lessons`) the `close` run that proposes some. With
// `options`: the question asked again, a typed lesson added, in place of `decision`.
async function propose(f) {
  try {
    if (f.options) {
      const d = (await json("astern", ["decisions", f.task, "--key", "keep", "--json"])).find((x) => x.id === f.decision);
      // Answered meanwhile: that answer counts.
      if (d?.state === "answered") return forget(f);
      if (d?.state === "open") {
        const r = await astern("withdraw", d.id);
        if (r.code !== 0) throw new Error(errorLine(r));
      }
      return await askKeep(f, f.options);
    }
    const { status } = await json("astern", ["show", f.task, "--json"]);
    if (status === "dropped") return forget(f);
    if (status !== "concluded") return;
    const r = await astern("lessons", f.task, "--json");
    // Exit 2, a usage error: an astern with no `lessons`.
    if (r.code !== 0 && r.code !== 2) throw new Error(errorLine(r));
    const options = r.code === 0 ? keepOptions(JSON.parse(r.stdout)) : [];
    if (options.length) return await askKeep(f, options);
    // Once across copies: unlike a question, a run started twice stays two.
    if (await claim(`close.${f.task}.${f.at}`)) await startRun({ ...f, pending: false });
  } catch (e) {
    const why = String(e.message ?? e).slice(0, 200);
    if (warned.has(`${f.task} ${why}`)) return;
    warned.add(`${f.task} ${why}`);
    notify({ title: `${f.task}: lessons not asked yet`, body: why, level: "warning" });
  }
}

// Under an open key, astern gives back the open question: never two.
async function askKeep(f, options) {
  const r = await astern("ask", f.task, KEEP_QUESTION, "--key", "keep", "--multi", "--json", ...options.map((o) => `--option=${o}`));
  if (r.code !== 0) throw new Error(errorLine(r));
  forget(f);
  if (JSON.parse(r.stdout).differs) notify({ title: `${f.task}: lessons not asked`, body: "Another question already waits under keep.", level: "warning" });
  await reloadTasks();
}

// A lesson typed in the question's row: recorded, then the question asked again with it. Returns its text as astern
// holds it, or null when the field must keep what was typed.
export async function learnLesson(decision, text) {
  const r = await astern("learn", "--json", BY_ME, "--", decision.task, text);
  if (r.code !== 0) return failed(`${decision.task}: lesson not recorded`, r), null;
  const mine = JSON.parse(r.stdout).lesson.text;
  if (decision.options.includes(mine)) return mine;
  const list = await astern("lessons", decision.task, "--json");
  if (list.code !== 0) return failed(`${decision.task}: lesson recorded, not shown`, list), null;
  const options = keepOptions(JSON.parse(list.stdout), decision.options, mine);
  if (options.length > MAX_OPTIONS) {
    notify({ title: `${decision.task}: lesson recorded, not shown`, body: "The question is full.", level: "warning" });
    return mine;
  }
  // Recorded before the question is withdrawn, so that its proposals cannot be lost.
  await propose(follow({ task: decision.task, name: "keep", why: "asked again", decision: decision.id, options, pending: true }));
  return mine;
}

// Read afresh, before asking and again before acting: the task, who shares its ticket, my open PRs and its linked
// ones. Throws when unknown.
async function checkTicket(id) {
  const [shown, open, gh] = await Promise.all([json("astern", ["show", id, "--json"]), json("astern", ["list", "--json"]),
    json("gh", ["api", "graphql", "-f", `query={ search(query: "is:pr is:open author:@me archived:false", type: ISSUE, first: 100) { nodes { ... on PullRequest { title url headRefName } } } }`])]);
  const task = fromAstern(shown);
  const prs = gh.data.search.nodes.map((p) => ({ title: p.title, url: p.url, branch: p.headRefName }));
  if (task.jira) prs.push(...await linkedOpenPrs(task.prLinks, prs));
  return { ...ticketToClose(task, open.map(fromAstern), prs), status: task.status };
}

// Closed tasks whose ticket question is still to be asked: GitHub or astern did not answer, or the app quit.
const setUnasked = (f) => setShared("hub.unasked", f(shared("hub.unasked") ?? []));
let asking = false;
export async function settleAsks() {
  if (asking) return;
  asking = true;
  try {
    for (const f of followups().filter((x) => x.pending)) await propose(f);
    for (const id of shared("hub.unasked") ?? []) await askTicket(id);
  } finally {
    asking = false;
  }
}

const warned = new Set();
async function askTicket(id) {
  const settled = () => setUnasked((l) => l.filter((x) => x !== id));
  try {
    const { status } = await json("astern", ["show", id, "--json"]);
    // Not closed yet, or no longer: kept for when it is.
    if (status !== "concluded" && status !== "dropped") return;
    const { key, why } = await checkTicket(id);
    if (!key) {
      settled();
      return why && notify({ title: `${id}: ticket left open`, body: why });
    }
    const r = await astern("ask", id, (status === "dropped" ? dropQuestion : closeQuestion)(key), "--key", "close-ticket", "--option=yes", "--option=no", "--json");
    if (r.code !== 0) return failed(`${id}: ${key} not asked`, r);
    settled();
    if (JSON.parse(r.stdout).differs) notify({ title: `${id}: ${key} not asked`, body: "Another question already waits under close-ticket.", level: "warning" });
    await reloadTasks();
  } catch (e) {
    // Never readable: a row in the Queue, to dismiss once the ticket is seen to, or to run again once unlinked.
    if (e.gone) {
      settled();
      const f = follow({ task: id, name: "ticket", why: "linked pull request" });
      patch(f, { state: "failed", summary: `Ticket not asked: ${e.message}. Close it yourself, or unlink and run again.` });
      return notify({ title: `${id}: ticket left open, not asked`, body: e.message.slice(0, 200), level: "warning" });
    }
    // Retried at every refresh: said once per reason.
    if (warned.has(`${id} ${e.message}`)) return;
    warned.add(`${id} ${e.message}`);
    notify({ title: `${id}: ticket left open, not asked`, body: String(e.message ?? e).slice(0, 200), level: "warning" });
  }
}

const follow = (f) => {
  const entry = { ...f, at: Date.now(), state: "starting", summary: "" };
  setFollowups((l) => [...l.filter((x) => !same(x, f)), entry]);
  return entry;
};

// Starts a run in a terminal of its own, with no space, and follows it (pollFollowups). `f`: { task, name, why, … }.
// Whatever asked for it is checked again here: the task still closed (or started), the answer still a person's.
async function startRun(f) {
  f = follow(f);
  const fail = (summary) => patch(f, { state: "failed", summary });
  const drop = (title, body) => {
    forget(f);
    notify({ title, body, level: "warning" });
  };
  try {
    const shown = await json("astern", ["show", f.task, "--json"]);
    const starting = f.name === "start-ticket";
    const wanted = starting ? ["in_progress"] : f.name === "close-ticket" ? ["concluded", "dropped"] : ["concluded"];
    if (!wanted.includes(shown.status)) return drop(`${f.task}: ${f.name} not run`, starting ? "The task is not in progress." : "The task is not closed.");
    let d;
    if (f.name !== "close" && !starting) {
      d = (await json("astern", ["decisions", f.task, "--json"])).find((x) => x.id === f.why);
      if (!d || !wantsAction(d)) return drop(`${f.task}: ${f.name} not run`, "Its question is no longer answered so.");
      if (byAgent(d)) return drop(`${f.task}: ${f.name} not run`, "Answered by an agent: only your own answer counts.");
    }
    const agent = await setting("agent");
    let args;
    if (f.name === "close") args = closeArgs({ id: f.task, why: f.why, agent, session: f.session, prs: f.prs });
    else {
      let prompt, tools;
      if (f.name === "keep") {
        const lessons = chosen(d);
        patch(f, { lessons });
        tools = mcpTools((await setting("keep_tools")) || KEEP_TOOLS);
        if (!tools.length) return fail("keep_tools in ~/.hub/state.yaml names no MCP tool.");
        const project = await setting("keep_project");
        if (!project) return fail("Set keep_project in ~/.hub/state.yaml: the knowledge base project the lessons go to.");
        prompt = keepPrompt(f.task, lessons, tools, project);
      } else if (starting) {
        const key = fromAstern(shown).jira;
        if (!JIRA_KEY.test(key ?? "")) return drop(`${f.task}: ticket not moved`, "The task has no ticket.");
        tools = mcpTools(await setting("close_ticket_tool"));
        if (tools.length !== 1) return fail(`Set close_ticket_tool in ~/.hub/state.yaml, or move ${key} to "En cours" yourself.`);
        prompt = startTicketPrompt(key, tools);
      } else {
        const { key, why, status } = await checkTicket(f.task);
        if (!key || !isCloseQuestion(d, key, status)) return drop(`${f.task}: ticket not closed`, why || "The answered question is not the board's.");
        tools = mcpTools(await setting("close_ticket_tool"));
        if (tools.length !== 1) return fail(`Set close_ticket_tool in ~/.hub/state.yaml, or close ${key} yourself.`);
        prompt = ticketPrompt(key, tools);
      }
      args = runArgs({ id: f.task, name: f.name, why: f.why, agent, prompt, tools });
    }
    const r = await sh("hc", ["run", "--bg", "--no-parent", "--no-notify", "--rm", "--json", "--label", `hub.run=${f.name}`,
      "--cwd", home(), "--", "zsh", ...args]);
    if (r.code !== 0) fail(errorLine(r));
  } catch (e) {
    fail(String(e.message ?? e).slice(0, 200));
  }
}

// An answer, and a "Run again", is acted on once: whoever makes its folder does it, across copies and restarts.
const CLAIMS = () => `${home()}/.hub/claims`;
async function claim(name) {
  await sh("mkdir", ["-p", CLAIMS()]);
  const dir = `${CLAIMS()}/${name}`;
  const r = await sh("mkdir", [dir]);
  if (r.code === 0) return true;
  // Retried at every refresh: said once.
  if ((await sh("test", ["-d", dir])).code !== 0 && !warned.has(dir)) {
    warned.add(dir);
    failed("hub: an answer was not acted on", r);
  }
  return false;
}

// Starts what my answers ask for, wherever they were given.
export async function settleDecisions() {
  const d = data();
  if (!d?.astern || d.old || !d.decisions || !actionsDue(d.decisions, new Set()).length) return;
  const claimed = new Set((await sh("ls", [CLAIMS()]).catch(() => null))?.stdout.split("\n"));
  for (const { claim: name, decision: _, ...f } of actionsDue(d.decisions, claimed)) {
    if (await claim(name)) await startRun(f);
  }
}

export async function runAgain(f) {
  if (f.name === "start") return startTask(f.task);
  // The ticket question kept back by a link that could not be read.
  if (f.name === "ticket") {
    forget(f);
    setUnasked((l) => [...l.filter((x) => x !== f.task), f.task]);
    return settleAsks();
  }
  // A close that never got as far as its ticket question asks it now. Read before claiming: a failure here must
  // leave the button working.
  let unasked = false;
  try {
    unasked = f.name === "close" && !(await json("astern", ["decisions", f.task, "--key", "close-ticket", "--json"])).length;
  } catch (e) {
    return notify({ title: `${f.task}: not run again`, body: String(e.message ?? e).slice(0, 200), level: "error" });
  }
  if (!(await claim(`again.${f.task}.${f.name}.${f.at}`))) return;
  if (unasked) setUnasked((l) => [...l.filter((x) => x !== f.task), f.task]);
  await startRun(f);
  await settleAsks();
}

// How many runs are going, and where the board's own stand.
export async function pollFollowups() {
  if (data()?.old !== false) return;
  const running = await json("astern", ["runs", "--running", "--json"]).catch(() => null);
  if (running) setShared("hub.running", running.filter((r) => !isRoutineRun(r)).length);
  let ended = false;
  for (const f of followups().filter((x) => x.state !== "failed" && !x.pending)) {
    // A start is no `astern run`.
    if (f.name === "start") {
      if (Date.now() - f.at > START_LOST_MS) patch(f, { state: "failed", summary: "Interrupted." });
      continue;
    }
    const runs = await json("astern", ["runs", f.task, "--json"]).catch(() => null);
    if (!runs) continue;
    const { state, summary } = followupState(f, runs, Date.now());
    ended ||= state === "ok" || state === "failed";
    if (state === "ok") forget(f);
    else if (state !== f.state) patch(f, { state, summary });
  }
  if (ended) await reloadTasks();
}

export async function answerDecision(decision, answers, { free = false } = {}) {
  const r = await astern("answer", decision.id, BY_ME, ...(free ? [`--text=${answers[0]}`] : ["--", ...answers]));
  if (r.code !== 0) failed(`${decision.task}: not answered`, r);
  else keepAnswer(decision, answers.join(", "));
  await reloadTasks();
  await settleAnswers();
  return r.code === 0;
}

// ---- The answer to an agent's question, typed in its terminal (README, "Questions of an agent") ----
// The board's own questions, whoever asked under their key: nobody to wake.
const BOARD_KEYS = ["repo", "keep", "close-ticket"];
const unsent = () => shared("hub.answers") ?? [];

function keepAnswer({ id, task, key, author, question }, answer) {
  if (BOARD_KEYS.includes(key) || !authorTerminals(author)) return;
  // The agent is told to record an answer given in its conversation: this one is.
  const line = `Answer to ${id}, already recorded on the task (${oneLine(question)}): ${oneLine(answer, Infinity)}`;
  setShared("hub.answers", [...unsent().filter((x) => x.id !== id), { id, task, author, line, at: Date.now() }]);
}

// Sends what is kept. An agent at a permission prompt is left for later: the line would answer the prompt.
export async function settleAnswers() {
  for (const x of unsent()) {
    const agent = authorAgent(x.author, data()?.tasks.find((t) => t.id === x.task));
    // Once across copies of the mod.
    if (agent?.status === "blocked" || !(await claim(`answer.${x.id}.${x.at}`))) continue;
    setShared("hub.answers", unsent().filter((y) => y.id !== x.id));
    if (agent) await say(agent.address, x.line, { task: x.task, why: `answer ${x.id}` });
    else notify({ title: `${x.task}: answer kept on the task`, body: "No live agent to send it to." });
  }
}

export async function withdrawDecision(decision) {
  const r = await astern("withdraw", decision.id);
  if (r.code !== 0) failed(`${decision.task}: not withdrawn`, r);
  await reloadTasks();
}

// ---- Board sessions (README, "Board sessions"): one live herdr-core terminal per kind, per task for a spec or lessons ----
// How long a start stands for its terminal, until terminals() lists it: a second click starts nothing.
const STARTING_MS = 30_000;
const starting = () => shared("hub.starting") ?? {};
const setStarting = (key, v) => setShared("hub.starting", { ...starting(), [key]: v });

// { address, started }: the live session, else one started with `prompt`. No address: still starting, or it failed
// (said here).
async function session(kind, task, prompt) {
  const live = terminals().find((t) => t.labels?.["hub.session"] === kind && (t.labels["hub.task"] ?? "") === task && t.state !== "finished");
  if (live) return { address: live.address };
  const key = `${kind} ${task}`;
  const pending = starting()[key];
  if (pending && Date.now() - pending.at < STARTING_MS) return { address: pending.address };
  // Set before anything is awaited: a second click finds it.
  const at = Date.now();
  setStarting(key, { at });
  try {
    // The one that explains lessons is not work on its closed task, which would then get lessons and a cost of it.
    const argv = sessionArgv(kind === "lessons" ? "" : task, await setting("start_claude"), prompt);
    if (!argv) throw new Error(`Not a task: ${task}`);
    const r = await must(sh("hc", ["run", "--bg", "--no-parent", "--no-notify", "--json", "--label", `hub.session=${kind}`,
      ...(task ? ["--label", `hub.task=${task}`] : []), "--cwd", await workFolder(), "--", ...argv]));
    const { address } = JSON.parse(r.stdout);
    if (!address) throw new Error("hc run gave no terminal");
    setStarting(key, { at, address });
    return { address, started: true };
  } catch (e) {
    setStarting(key, undefined);
    notify({ title: `hub: ${kind} session not started`, body: String(e.message ?? e).slice(0, 200), level: "error" });
    return {};
  }
}

// The app learns of a terminal `hc run` made a moment later: until then terminal.peek fails ("no running terminal").
// `sleep`: the mod has no timer outside a view.
async function listed(address) {
  for (let i = 0; i < 50; i++) {
    if (terminals().some((t) => t.address === address)) return true;
    await sh("sleep", ["0.2"]);
  }
  return false;
}

// The button of a session: peeks at it, started first if none lives.
export async function openSession(kind, task, prompt) {
  const { address } = await session(kind, task, prompt);
  if (!address) return;
  if (await listed(address)) return focusAgent(address, { session: true });
  notify({ title: `hub: ${kind} session started, not shown`, body: "Herdr does not list its terminal yet: open it again in a moment.", level: "warning" });
}

// Runs a /hub command in the hub session.
export async function hub(command) {
  const { address, started } = await session("hub", "", command);
  if (started) return notify({ title: "hub", body: `Started the hub session for ${command}` });
  if (address) return say(address, command);
  if (starting()["hub "]) notify({ title: "hub", body: `The hub session is still starting: ${command} not sent.`, level: "warning" });
}

// Removes a finished session's terminal and handoff; the failed `hc rm`, else nothing.
async function removeSession(address) {
  const r = await sh("hc", ["rm", address]);
  if (r.code !== 0) return r;
  await sh("rm", ["-f", handoffFile(address)]);
  setShared("hub.starting", Object.fromEntries(Object.entries(starting()).filter(([, v]) => v && v.address !== address)));
}

export async function endSession(address) {
  const killed = await sh("hc", ["kill", address]);
  const r = await removeSession(address);
  if (r) failed(`hub: session ${address} not ended`, killed.code !== 0 ? killed : r);
}

// The sessions that ended by themselves.
export async function cleanSessions() {
  const r = await sh("hc", ["ls", "--all", "--json"]).catch(() => null);
  let list = [];
  try { list = JSON.parse(r.stdout).terminals; } catch {}
  for (const t of list) if (t.labels?.["hub.session"] && t.state === "finished") await removeSession(t.address);
}

// The center shows the Tasks page or the work (the shown tab).
export function show(page) {
  if (page) setShared("hub.page", page);
  run("layout.select", { stack: "center", child: page ? "page" : "main" });
}
// Goes to an agent. A board session has no space: it is peeked at over the current tab, never focused.
export function focusAgent(address, { session = false } = {}) {
  const s = boardSessions().find((a) => a.address === address);
  show(null);
  if (!s && !session) {
    setShared("hub.peeked", null);
    return run("agent.focus", { terminal: address });
  }
  // Like Herdr's "done": a finished turn is seen once looked at. A question stays.
  if (s?.status === "done" && !turnOf(ask(address))) dismiss(s);
  // Where ⌘J goes on from: a peek may leave the focus on the tab under it.
  setShared("hub.peeked", { address, under: focused()?.terminal });
  run("terminal.peek", { terminal: address });
}

// A PR's unresolved review threads, and its reviews that say something, as one list.
const THREADS = `query($o: String!, $n: String!, $p: Int!) { repository(owner: $o, name: $n) { pullRequest(number: $p) {
  reviewThreads(first: 100) { nodes { isResolved isOutdated path line originalLine
    comments(first: 20) { nodes { author { login __typename } body url createdAt } } } }
  reviews(last: 30) { nodes { state body url createdAt author { login __typename } } } } } }`;
export async function reviewComments(pr) {
  const [, o, n] = pr.url.match(/github\.com\/([^/]+)\/([^/]+)\/pull/);
  const g = (await json("gh", ["api", "graphql", "-f", `query=${THREADS}`, "-f", `o=${o}`, "-f", `n=${n}`, "-F", `p=${pr.number}`])).data.repository.pullRequest;
  const who = (a) => ({ author: a?.login ?? "ghost", bot: a?.__typename === "Bot" });
  return [
    ...g.reviews.nodes.filter((r) => r.body.trim()).map((r) => ({ pr, id: r.url, state: r.state, ...who(r.author),
      comments: [{ ...who(r.author), body: r.body, url: r.url, at: Date.parse(r.createdAt) }] })),
    ...g.reviewThreads.nodes.filter((t) => !t.isResolved).map((t) => ({ pr, id: t.comments.nodes[0]?.url, path: t.path, line: t.line ?? t.originalLine,
      outdated: t.isOutdated, ...who(t.comments.nodes[0]?.author),
      comments: t.comments.nodes.map((c) => ({ ...who(c.author), body: c.body, url: c.url, at: Date.parse(c.createdAt) })) })),
  ].sort((a, b) => a.comments[0].at - b.comments[0].at);
}

// A PR's CI checks. gh exits 8 while some are pending and 1 when some fail, still printing them.
export async function prChecks(pr) {
  const r = await sh("gh", ["pr", "checks", pr.url, "--json", "name,state,bucket,link,startedAt,completedAt,workflow"]);
  try { return JSON.parse(r.stdout); } catch { throw new Error(r.stderr.trim().split("\n")[0] || `gh pr checks: exit ${r.code}`); }
}

// The worktree to diff: cwd itself when it is one, else (an agent started in a bare repo's root,
// as worktrunk lays them out) the worktree checked out on one of the task's branches.
export async function worktreeOf(cwd, branches) {
  const inside = await sh("git", ["-C", cwd, "rev-parse", "--is-inside-work-tree"]);
  if (inside.stdout.trim() === "true") return cwd;
  const list = await sh("git", ["-C", cwd, "worktree", "list", "--porcelain"]);
  const trees = list.stdout.split("\n\n").map((b) => ({ path: b.match(/^worktree (.+)$/m)?.[1], branch: b.match(/^branch refs\/heads\/(.+)$/m)?.[1]?.toLowerCase() }));
  for (const br of branches.filter(Boolean).map((b) => b.toLowerCase())) {
    const hit = trees.find((t) => t.branch === br);
    if (hit) return hit.path;
  }
  return null;
}

// ---- Routines: commands from ~/.hub/routines.yaml, each run a herdr-core terminal with no space
// (out of the sidebar), labelled hub.routine=<name>. Its terminals, finished ones included, are the run
// history: the rail reads them (pollRuns) into shared("hub.runs"), newest first.
export const ROUTINES = `${home()}/.hub/routines.yaml`;
export const KEEP_RUNS = 5;
export const runsOf = (name) => shared("hub.runs")?.[name] ?? [];
export const isRunning = (name) => runsOf(name).some((t) => t.state !== "finished");

// `ev` ({ event, pr, task }): the GitHub change that triggered it, recorded as a run of the task when it has one; `why`: otherwise, what started it. Event runs may overlap (one per PR);
// scheduled and manual ones don't. `cwd` may hold {repo}, the PR's repo.
export async function runRoutine(r, ev, why = "by hand") {
  if (!ev && isRunning(r.name)) return notify({ title: `Routine ${r.name}`, body: "Still running: not started again." });
  const cwd = String(r.cwd ?? "~").replace("{repo}", ev?.pr.repo ?? "").replace(/^~(?=\/|$)/, home());
  if (ev) why = `${ev.event} ${ev.pr.repo}#${ev.pr.number}`;
  await freshBins();
  const args = routineArgs({ astern: bin("astern"), claudeDir: shared("hub.bin")?.CLAUDE_CONFIG_DIR, id: ev?.task, name: r.name, why, cmd: withEvent(r.run, ev) });
  const res = await sh("hc", ["run", "--bg", "--no-parent", "--json", "--label", `hub.routine=${r.name}`, "--label", `hub.why=${why}`,
    "--cwd", cwd, "--", ...args]);
  if (res.code !== 0) notify({ title: `Routine ${r.name} did not start`, body: res.stderr.trim().slice(0, 200), level: "error" });
}

// Every routine's runs: hc ls filtered by label (state, exit code), plus hc get once per run for its start
// time and why it ran.
const started = new Map();
export async function readRuns(routines) {
  const out = {};
  for (const r of routines) {
    const ls = await sh("hc", ["ls", "--all", "--json", "--label", `hub.routine=${r.name}`]).catch(() => null);
    let list = [];
    try { list = JSON.parse(ls.stdout).terminals; } catch { continue; }
    for (const t of list) if (!started.has(t.address)) {
      const g = await sh("hc", ["get", t.address, "--json"]).catch(() => null);
      try { const j = JSON.parse(g.stdout); started.set(t.address, { at: j.created_ms, why: j.labels?.["hub.why"] ?? "" }); } catch {}
    }
    out[r.name] = list.map((t) => ({ address: t.address, state: t.state, exit_code: t.exit_code, created_ms: started.get(t.address)?.at ?? 0, why: started.get(t.address)?.why ?? "" }))
      .sort((a, b) => b.created_ms - a.created_ms);
  }
  return out;
}

// The run log, newest first (persisted in shared state): every finished run with the end of its output, kept past
// its terminal. The whole output goes to its own file, ~/.hub/routines/runs/<routine>/<date>.log, removed when
// the run leaves the log. The Routines page reads both; `read` is the inbox's mark.
const LOG_MAX = 300;
export const runLog = () => shared("hub.runlog") ?? [];
export const setRunLog = (f) => setShared("hub.runlog", f(runLog()));
export async function recordRun(name, t) {
  const id = `${t.address}:${t.created_ms}`;
  if (runLog().some((e) => e.id === id)) return null;
  const [g, r] = await Promise.all([sh("hc", ["get", t.address, "--json"]), sh("hc", ["read", t.address])].map((p) => p.catch(() => ({ stdout: "" }))));
  let j = {};
  try { j = JSON.parse(g.stdout); } catch {}
  const text = r.stdout.replace(/\s+$/, "");
  const lines = text.split("\n");
  const d = new Date(t.created_ms);
  const p2 = (n) => String(n).padStart(2, "0");
  const dir = `${home()}/.hub/routines/runs/${name.replace(/[^\w.-]/g, "_")}`;
  const file = `${dir}/${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}_${t.address}.log`;
  const saved = await sh("mkdir", ["-p", dir]).then(() => writeTextFile(file, `${text}\n`, null)).then(() => true, () => false);
  const e = { id, name, address: t.address, started: t.created_ms, ended: j.finished_ms ?? Date.now(), code: t.exit_code, why: t.why,
    output: lines.slice(-80).join("\n"), summary: (lines.filter((l) => l.trim()).at(-1) ?? "").trim().slice(0, 160), read: false,
    log: saved ? file : null };
  const log = runLog();
  for (const old of log.slice(LOG_MAX - 1)) if (old.log) sh("rm", ["-f", old.log]);
  setShared("hub.runlog", [e, ...log].slice(0, LOG_MAX));
  return e;
}

// Pauses or resumes a routine in routines.yaml (yq keeps the comments).
export async function setPaused(name, paused) {
  const r = await sh("yq", ["-i", `(.[] | select(.name == ${JSON.stringify(name)})).paused = ${paused}`, ROUTINES]);
  if (r.code !== 0) notify({ title: `Could not ${paused ? "pause" : "resume"} ${name}`, body: r.stderr.trim().slice(0, 200), level: "error" });
  run("hub.refresh");
}
