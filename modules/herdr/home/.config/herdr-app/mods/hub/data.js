// Data and actions shared by every hub view. The rail copy (always shown) fetches and shares;
// the other copies only read shared("hub.data") and the live herdr state.
import { agents, terminals, spaces, exec, home, run, shared, setShared, notify } from "herdr";
import { isTaskPr } from "./logic.js";

export const SHOWN = ["inbox", "spec", "ready", "in_progress", "review", "on_hold"];

// The app's programs get a bare PATH: mise's tools are looked up once in an interactive zsh
// (where mise is activated) and shared with every copy as absolute paths.
export const bin = (name) => shared("hub.bin")?.[name] ?? name;
export async function resolveBins() {
  const r = await exec("zsh", ["-lic", 'for b in yq gh hc git wt; do print -r -- "$b=$(whence -p $b)"; done'], { timeout: 20_000 });
  setShared("hub.bin", Object.fromEntries(r.stdout.split("\n").map((l) => l.split("=")).filter(([k, v]) => k && v)));
}

export async function sh(cmd, args, opts = {}) {
  return exec(bin(cmd), args, { timeout: 30_000, ...opts });
}
async function json(cmd, args) {
  const r = await sh(cmd, args);
  if (r.code !== 0) throw new Error(`${cmd}: ${r.stderr.trim().split("\n")[0] || r.code}`);
  return JSON.parse(r.stdout);
}

const PR = `number title url isDraft headRefName updatedAt additions deletions repository { nameWithOwner }`;
const query = (weekAgo) => `{
  open: search(query: "is:pr is:open author:@me archived:false", type: ISSUE, first: 100) { nodes { ... on PullRequest { ${PR}
    reviewDecision mergeable commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } }
  merged: search(query: "is:pr is:merged author:@me sort:updated-desc", type: ISSUE, first: 60) { nodes { ... on PullRequest { ${PR} mergedAt } } }
  week: search(query: "is:pr is:merged author:@me merged:>=${weekAgo}", type: ISSUE, first: 1) { issueCount }
  reviews: search(query: "is:pr is:open review-requested:@me archived:false sort:updated-desc", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PR}
    author { login __typename } } } }
  direct: search(query: "is:pr is:open user-review-requested:@me archived:false", type: ISSUE, first: 50) { nodes { ... on PullRequest { url } } }
}`;
const repoOf = (pr) => pr.repository.nameWithOwner.replace(/^doctolib\//, "");
const base = (pr) => ({ number: pr.number, title: pr.title, url: pr.url, repo: repoOf(pr), isDraft: pr.isDraft, branch: pr.headRefName,
  updated: Date.parse(pr.updatedAt), add: pr.additions, del: pr.deletions });

export async function fetchData() {
  const errors = [];
  const settle = (p, empty) => p.catch((e) => (errors.push(String(e.message ?? e)), empty));
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const [all, gh] = await Promise.all([
    settle(json("yq", ["-o", "json", `${home()}/.hub/tasks.yaml`]), []),
    settle(json("gh", ["api", "graphql", "-f", `query=${query(weekAgo)}`]), null),
  ]);
  const g = gh?.data;
  const direct = new Set((g?.direct.nodes ?? []).map((pr) => pr.url));
  return {
    tasks: all.filter((t) => SHOWN.includes(t.status)),
    done: all.filter((t) => t.status === "done").slice(-20).reverse(),
    mine: (g?.open.nodes ?? []).map((pr) => ({ ...base(pr), ci: pr.commits.nodes[0]?.commit.statusCheckRollup?.state,
      review: pr.reviewDecision ?? undefined, isConflicting: pr.mergeable === "CONFLICTING" })),
    merged: (g?.merged.nodes ?? []).map((pr) => ({ ...base(pr), mergedAt: Date.parse(pr.mergedAt) })),
    week: g?.week.issueCount ?? 0,
    reviews: (g?.reviews.nodes ?? []).map((pr) => ({ ...base(pr), author: pr.author?.login, bot: pr.author?.__typename === "Bot",
      direct: direct.has(pr.url) })),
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
export const prsOf = (t, d = data()) => (t ? (d?.mine ?? []).filter((pr) => isTaskPr(t, pr)) : []);
// When the agent's tab last changed state.
export function changedAt(a) {
  for (const s of spaces()) for (const tab of s.tabs) if (tab.id === a.tab) return tab.changed_at ?? null;
  return null;
}

// What needs me: blocked agents, and agents whose turn ended on a question. Dismissed ones
// stay hidden until their state changes again (seq).
export function needs() {
  const dismissed = shared("hub.dismissed") ?? {};
  return agents()
    .filter((a) => a.status === "blocked" || (a.status !== "working" && Boolean(ask(a.address)?.startsWith("❓"))))
    .filter((a) => dismissed[a.address] !== a.seq)
    .sort((a, b) => (changedAt(a) ?? 0) - (changedAt(b) ?? 0));
}
export const dismiss = (a) => setShared("hub.dismissed", { ...(shared("hub.dismissed") ?? {}), [a.address]: a.seq });

export async function say(terminal, text) {
  const r = await sh("hc", ["send", terminal, text]);
  if (r.code !== 0) notify({ title: `hub: send to ${terminal} failed`, body: r.stderr.trim(), level: "error" });
}
export const press = (terminal, keys) => sh("hc", ["keys", terminal, ...keys]);

// Runs a /hub command in the hub's own Claude: the agent of the space named "hub", started if none.
export function hub(command) {
  const a = agents().find((a) => a.space_name === "hub" && a.app === "claude-code");
  if (a) return say(a.address, command);
  run("space.new", { name: "hub", folder: home(), argv: ["zsh", "-lic", "claude"], task: command, focus: false });
  notify({ title: "hub", body: `Started the hub session for ${command}` });
}

// The center shows the Tasks page or the work (the shown tab).
export function show(page) {
  if (page) setShared("hub.page", page);
  run("layout.select", { stack: "center", child: page ? "page" : "main" });
}
export function focusAgent(address) {
  show(null);
  run("agent.focus", { terminal: address });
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
