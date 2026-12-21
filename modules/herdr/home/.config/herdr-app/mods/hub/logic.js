// Pure /hub rules, shared by the views and logic.test.mjs (node --test). No herdr imports here.

// A task's Jira keys: its own, then the linked ones (jira_links, e.g. the sub-tickets it carries).
export const jiraKeys = (t) => [t.jira, ...(t.jira_links ?? [])].filter(Boolean);

// A PR belongs to a task by one of its Jira keys (title or branch) or its branch name.
export function isTaskPr(t, pr) {
  const title = pr.title.toLowerCase();
  const branch = pr.branch?.toLowerCase() ?? "";
  const byKey = jiraKeys(t).some((k) => title.includes(k.toLowerCase()) || branch.includes(k.toLowerCase()));
  return Boolean(byKey || (t.branch && branch === t.branch.toLowerCase()));
}

// The column a task shows in: its status, moved on by its PRs (all merged, or all out of draft).
export function columnOf(d, t) {
  const open = d.mine.filter((pr) => isTaskPr(t, pr));
  if (["in_progress", "review"].includes(t.status) && !open.length && d.merged.some((pr) => isTaskPr(t, pr))) return "merged";
  if (t.status === "in_progress" && open.length && open.every((pr) => !pr.isDraft)) return "review";
  return t.status;
}

const failing = (ci) => ci === "FAILURE" || ci === "ERROR";

// Where one of my PRs stands, worst first: [label, theme color, action].
export function prState(pr) {
  if (failing(pr.ci)) return ["Blocked: CI is failing", "blocked", "Fix CI"];
  if (pr.isConflicting) return ["Blocked: conflicts", "blocked", "Resolve conflicts"];
  if (pr.review === "CHANGES_REQUESTED") return ["Blocked: changes requested", "blocked", "Address review"];
  if (pr.ci === "PENDING" || pr.ci === "EXPECTED") return ["Waiting on checks", "working", null];
  if (pr.isDraft) return pr.ci === "SUCCESS" ? ["Draft · checks pass", "muted", "Mark ready"] : ["Draft", "muted", null];
  if (pr.review === "APPROVED") return ["Ready to merge", "done", "Merge"];
  return ["Waiting for review", "muted", null];
}

// What a task's open PRs need, as [button, prompt for the task's agent].
export function prActions(prs) {
  const list = (pick) => prs.filter(pick).map((pr) => `${pr.repo}#${pr.number} (${pr.url})`).join(", ");
  return [
    ["Fix CI", list((pr) => failing(pr.ci)), "CI fails on {}: read the failed checks (gh pr checks, then the job logs), fix the cause and push. Say what it was."],
    ["Resolve conflicts", list((pr) => pr.isConflicting), "{} conflicts with its base branch: merge the base in, resolve the conflicts, run the tests and push."],
    ["Address review", list((pr) => pr.review === "CHANGES_REQUESTED"), "Changes were requested on {}: read every review comment, fix or answer each one, push, and tell me what you did not change and why."],
    ["Mark ready", list((pr) => pr.isDraft && pr.ci === "SUCCESS"), 'CI is green on draft {}: apply your "When done" rule (acceptance criteria, self-review), then mark it ready, or tell me what is missing.'],
  ].filter(([, l]) => l).map(([label, l, text]) => [label, text.replace("{}", l)]);
}

// PR transitions worth waking the agent for: CI went red, or a review asked for changes.
export function breaks(prev, pr) {
  const was = prev?.[pr.url];
  if (!was) return null;
  if (failing(pr.ci) && !failing(was.ci)) return "Fix CI";
  if (pr.review === "CHANGES_REQUESTED" && was.review !== "CHANGES_REQUESTED") return "Address review";
  return null;
}

// The hub task a Jira or GitHub PR link belongs to, if any.
export function taskOfUrl(d, url) {
  const jira = url.match(/atlassian\.net\/browse\/([A-Z][A-Z0-9]+-\d+)/)?.[1];
  if (jira) return d.tasks.find((t) => t.jira === jira) ?? d.tasks.find((t) => jiraKeys(t).includes(jira));
  const pr = url.match(/^(https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+)/)?.[1];
  const mine = pr && d.mine.find((p) => p.url === pr);
  return mine ? d.tasks.find((t) => isTaskPr(t, mine)) : undefined;
}

// The choices of the prompt at the bottom of an agent's screen (Claude's permission, question and
// trust dialogs), each with the keys that pick it: its digit for "1. …" lists, else arrow moves
// from the "❯" marked line, then Enter.
export function parseOptions(screen) {
  const lines = screen.split("\n").slice(-40);
  let block = [];
  for (const line of lines) {
    const m = line.match(/^\s*[❯›>]?\s*(\d+)\.\s+(\S.*?)\s*$/);
    if (!m) continue;
    const n = Number(m[1]);
    if (n === 1) block = [];
    if (n === block.length + 1) block.push({ n, label: m[2], keys: [String(n)] });
  }
  if (block.length >= 2) return block;
  const at = lines.findLastIndex((l) => /^\s*❯\s+\S/.test(l));
  if (at < 0) return [];
  let first = at, last = at;
  const item = (l) => /^\s*(❯\s+|\s{2,})\S/.test(l) && l.trim();
  while (first > 0 && item(lines[first - 1])) first--;
  while (last + 1 < lines.length && item(lines[last + 1])) last++;
  const items = lines.slice(first, last + 1).map((l) => l.replace(/^\s*❯?\s*/, "").trim());
  if (items.length < 2) return [];
  const sel = at - first;
  return items.map((label, i) => ({ n: i + 1, label, keys: [...Array(Math.abs(i - sel)).fill(i > sel ? "down" : "up"), "enter"] }));
}

export function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// A unified diff as files of lines, each with its old/new line number.
export function parseDiff(text) {
  const files = [];
  let file = null, oldNo = 0, newNo = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = { path: line.replace(/^diff --git a\/.* b\//, ""), add: 0, del: 0, lines: [] };
      files.push(file);
    } else if (!file || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ") || /^(new|deleted) file mode|^similarity|^rename |^Binary /.test(line)) {
      continue;
    } else if (line.startsWith("@@")) {
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      oldNo = Number(m?.[1] ?? 0); newNo = Number(m?.[2] ?? 0);
      file.lines.push({ kind: "hunk", text: line });
    } else if (line.startsWith("+")) {
      file.add++; file.lines.push({ kind: "add", text: line.slice(1), new: newNo++ });
    } else if (line.startsWith("-")) {
      file.del++; file.lines.push({ kind: "del", text: line.slice(1), old: oldNo++ });
    } else if (line.startsWith(" ")) {
      file.lines.push({ kind: "ctx", text: line.slice(1), old: oldNo++, new: newNo++ });
    }
  }
  return files;
}

// Every line comment as one message for the agent.
export function reviewMessage(scope, comments) {
  const items = comments.map((c) => `- ${c.path}:${c.line} \`${c.code.trim().slice(0, 120)}\`\n  ${c.text}`);
  return `Review of your ${scope} changes, ${comments.length} comment${comments.length > 1 ? "s" : ""}. Address each one (fix it, or tell me why not), then summarize what you changed:\n${items.join("\n")}`;
}

// Review comments (threads or review bodies) as one message for the task's agent.
export function commentsMessage(threads) {
  const one = (s) => s.replace(/\s+/g, " ").trim().slice(0, 600);
  const items = threads.map((t) => {
    const where = `${t.pr.repo}#${t.pr.number}${t.path ? ` ${t.path}${t.line ? `:${t.line}` : ""}` : ""}`;
    return `- ${where} (${t.comments[0].url})\n${t.comments.map((c) => `  ${c.author}: ${one(c.body)}`).join("\n")}`;
  });
  return `Review comments to address, ${threads.length}. For each one, fix it or tell me why not; reply on the thread only if I say so. Then push and summarize what you changed:\n${items.join("\n")}`;
}

// The bullets under a markdown heading matching re (e.g. a brief's acceptance criteria).
export function bulletsUnder(md, re) {
  const out = [];
  let inside = false;
  for (const line of (md ?? "").split("\n")) {
    if (/^#{1,6}\s/.test(line)) { inside = re.test(line); continue; }
    const m = inside && line.match(/^\s*(?:[-*]|\d+\.)\s+(?:\[[ x]\]\s+)?(.+)/);
    if (m) out.push(m[1].trim());
  }
  return out;
}

// A PR's checks (gh pr checks --json), worst first, with counts by bucket.
const BUCKET_ORDER = ["fail", "cancel", "pending", "pass", "skipping"];
export function checkSummary(checks) {
  const list = [...(checks ?? [])].sort((a, b) => BUCKET_ORDER.indexOf(a.bucket) - BUCKET_ORDER.indexOf(b.bucket) || a.name.localeCompare(b.name));
  const n = Object.fromEntries(BUCKET_ORDER.map((k) => [k, list.filter((c) => c.bucket === k).length]));
  return { list, n, running: n.pending > 0 };
}
