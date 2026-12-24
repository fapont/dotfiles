// The /hub cockpit in the Herdr app. One mod, several copies by props.view:
//   rail     sidebar top: Tasks / Work, with counts. Owns the data: fetches
//            ~/.hub and GitHub every minute, wakes agents whose PR broke, keeps the Dock badge,
//            reads blocked agents' dialog options, and takes the hub.* keys and palette entries.
//   spaces   sidebar: every space (click to switch), its agents, and what they ask me, answerable in place
//   page     center: Queue (what waits on me), Tasks (a Kanban) or Routines (layout stack "center", in place of the work)
//   review   right panel: the shown agent's diff, commented line by line, sent back as one review
//   status   status bar: need you / working / done / idle
//   panel-rail, brief, comments, prs   the right panel (panel.js): the shown task's brief, its
//            PRs' review comments sent back to its agent, its PRs and their CI checks
import { View } from "gpui-kit";
import { agents, focused, setShared, shared, setBadge, notify, props, checking, window, nextCommand, layout, run, hc as hcRun } from "herdr";
import { isTaskPr, prActions, breaks, parseOptions, ago, nextRun, prEvents, routinesFor, keepTasks, pollEvery, taskOfPr, WAKE_WHY } from "./logic.js";
import { fetchData, data, needs, queue, ask, agentOf, agentForPr, prsOf, say, hub, openSession, cleanSessions, show, focusAgent, open, runRoutine, readRuns, recordRun, readAgentBranches, reloadTasks, settleRepos, settleDecisions, settleAsks, settleAnswers, pollFollowups, sh, KEEP_RUNS, recordSteps } from "./data.js";
import { CI, REVIEW } from "./ui.js";
import { side, centerPage, counts, find } from "./side.js";
import { pages } from "./pages.js";
import { review } from "./review.js";
import { panel, PANEL_TABS } from "./panel.js";
import { routinesView } from "./routines.js";

const REFRESH_MS = 60_000;
const DEFINING_MS = 3_000;
// A recap when coming back to a task's space after this long.
const RECAP_MS = 15 * 60_000;

class Hub extends View {
  init(p, cx) {
    this.view = props()?.view ?? p?.view ?? "page";
    if (this.view === "review") this.initReview(cx);
    if (this.view === "spaces") this.initReplies();
    if (this.view === "page") { this.initPages(); this.initRoutines(); }
    if (["brief", "comments", "prs"].includes(this.view)) this.initPanel(cx);
    if (this.view !== "rail" || checking()) return;
    setShared("hub.opts", {}); // re-read dialogs with this build's parser
    // The tab bar (mod tabs) only keeps the side panel open on the tabs listed here, and the welcome left it empty.
    setShared("workspace.panels", PANEL_TABS);
    this.refresh(cx);
    cx.timer.every(REFRESH_MS, (cx) => window()?.visible !== false && this.refresh(cx));
    cx.timer.every(2_000, (cx) => this.readOptions(cx));
    cx.timer.every(DEFINING_MS, (cx) => this.pollDefinitions(cx));
    cx.timer.every(5_000, (cx) => { this.pollRuns(cx); this.pollFollowups(cx); cx.spawn(() => settleAnswers()); });
    cx.timer.every(30_000, () => this.schedule());
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") this.refresh(cx);
        else this.command(c);
      }
    });
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      let d = await fetchData();
      d.agentBranches = await readAgentBranches().catch(() => ({}));
      // GitHub failed (a 502, offline): keep what it said last time rather than empty lists.
      const prev = data();
      if (d.gh === false && prev) Object.assign(d, { mine: prev.mine, merged: prev.merged, week: prev.week, reviews: prev.reviews });
      // astern failed (the daemon did not answer), or the board read it since: keep those tasks.
      d = keepTasks(prev, d);
      if (d.notice && d.notice !== prev?.notice) notify({ title: "hub", body: d.notice, level: "warning", action: { name: "hub.tasks" } });
      this.wake(d);
      this.fire(d);
      setShared("hub.data", d);
      cx.notify();
      await settleRepos();
      await settleDecisions();
      await settleAsks();
      await cleanSessions();
      await recordSteps(d);
    });
  }

  // While a definition runs, reads the tasks alone so that its card follows.
  pollDefinitions(cx) {
    if (!data()?.tasks.some((t) => t.definition === "running")) { this.runningSince = null; return; }
    const now = Date.now();
    this.runningSince ??= now;
    // Half a second of slack for the timer's own drift.
    if (this.defining || window()?.visible === false || now - (this.polledAt ?? 0) < pollEvery(now - this.runningSince) - 500) return;
    this.polledAt = now;
    this.defining = true;
    cx.spawn(async (cx) => {
      await reloadTasks().finally(() => (this.defining = false));
      cx.notify();
    });
  }

  // Starts the routines listening to what changed on GitHub since the last fetch, even one made before the
  // app was closed. Skipped when GitHub did not answer (its lists would look emptied, then refilled).
  fire(d) {
    if (!d.gh) return;
    let prev = null;
    try { prev = JSON.parse(localStorage.getItem("hub.events.prev") ?? "null"); } catch {}
    const pick = (pr) => ({ url: pr.url, repo: pr.repo, number: pr.number, branch: pr.branch, title: pr.title, ci: pr.ci, review: pr.review, isConflicting: pr.isConflicting, threads: pr.threads, bot: pr.bot });
    const next = { mine: d.mine.map(pick), merged: d.merged.map(pick), reviews: d.reviews.map(pick) };
    for (const ev of prEvents(prev, next)) {
      const rs = routinesFor(d.routines ?? [], ev);
      // Only my own PRs have an agent on them; a review asked from me has none.
      if (rs.length && ev.event !== "review-requested") ev.agent = agentForPr(ev.pr, d)?.address;
      if (rs.length) ev.task = taskOfPr(d, ev.pr)?.id;
      for (const r of rs) runRoutine(r, ev);
    }
    try { localStorage.setItem("hub.events.prev", JSON.stringify(next)); } catch {}
  }

  // Starts the routines that are due. A routine seen for the first time starts counting from now;
  // one whose slot passed while the app was closed runs once when it opens again.
  schedule() {
    const routines = data()?.routines;
    if (!routines) return;
    let last = {};
    try { last = JSON.parse(localStorage.getItem("hub.routines.last") ?? "{}"); } catch {}
    const now = Date.now();
    for (const r of routines) {
      last[r.name] ??= now;
      const next = nextRun(r.when, last[r.name]);
      if (r.paused || next === null || next > now) continue;
      last[r.name] = now;
      runRoutine(r, null, `scheduled · ${r.when}`);
    }
    try { localStorage.setItem("hub.routines.last", JSON.stringify(last)); } catch {}
    setShared("hub.routineLast", last);
  }

  // Routines' runs into shared("hub.runs"); each one that ends goes to the run log, with a toast (as the
  // routine's `notify` says: always, failed or never) opening the Routines page; old terminals removed.
  pollRuns(cx) {
    const routines = data()?.routines;
    if (!routines?.length || this.polling) return;
    this.polling = true;
    cx.spawn(async () => {
      const runs = await readRuns(routines).finally(() => (this.polling = false));
      const before = shared("hub.runs");
      for (const [name, list] of Object.entries(runs)) {
        for (const t of list) {
          const was = before?.[name]?.find((x) => x.address === t.address);
          if (!before || t.state !== "finished" || (was && was.state === "finished")) continue;
          const ok = t.exit_code === 0;
          const mode = routines.find((r) => r.name === name)?.notify ?? "always";
          recordRun(name, t).then((e) => e && (mode === "always" || (mode === "failed" && !ok))
            && notify({ title: `Routine ${name}: ${ok ? "done" : `failed (exit ${t.exit_code})`}`, body: e.summary || "See it in Routines",
              level: ok ? "success" : "error", action: { name: "hub.routines-open" } }));
        }
        for (const old of list.filter((t) => t.state === "finished").slice(KEEP_RUNS)) sh("hc", ["rm", old.address]);
      }
      setShared("hub.runs", runs);
    });
  }

  pollFollowups(cx) {
    if (this.following || window()?.visible === false) return;
    this.following = true;
    cx.spawn(async (cx) => {
      await pollFollowups().finally(() => (this.following = false));
      cx.notify();
    });
  }

  // Blocked agents' dialog choices, read off their screen once per state change.
  readOptions(cx) {
    const opts = shared("hub.opts") ?? {};
    const stale = agents().filter((a) => a.status === "blocked" && opts[a.address]?.seq !== a.seq);
    if (!stale.length) return;
    cx.spawn(async () => {
      const next = { ...opts };
      for (const a of stale) {
        const r = await hcRun(["read", a.address, "--lines", "0"]).catch(() => null);
        next[a.address] = { seq: a.seq, options: r?.code === 0 ? parseOptions(r.stdout) : [] };
      }
      setShared("hub.opts", next);
    });
  }

  // Tells the agent on a PR of mine what it needs, once per transition: CI red, changes requested, new review comments
  // (fix them), or CI green on a draft (mark it ready). To the
  // agent of its hub task, else any agent on its branch (one that opened it). It fixes it with the pr-care skill.
  wake(d) {
    let prev = null;
    try { prev = JSON.parse(localStorage.getItem("hub.prs") ?? "null"); } catch {}
    for (const pr of d.mine) {
      const kind = breaks(prev, pr);
      const text = kind && prActions([pr]).find(([label]) => label === kind)?.[1];
      const a = text && agentForPr(pr, d);
      if (!a) continue;
      const task = d.tasks.find((t) => t.herdr && t.herdr === a.space) ?? taskOfPr(d, pr);
      say(a.address, text, { task: task?.id, why: WAKE_WHY[kind] });
      notify({ title: `${pr.repo}#${pr.number}: ${kind}`, body: `${a.space_name}'s agent is on it`, level: "warning", action: { name: "agent.focus", args: { terminal: a.address } } });
    }
    try { localStorage.setItem("hub.prs", JSON.stringify(Object.fromEntries(d.mine.map((pr) => [pr.url, { ci: pr.ci, review: pr.review, threads: pr.threads }])))); } catch {}
  }

  command(c) {
    const page = centerPage();
    if (c === "todo") c = "tasks";
    if (c === "tasks" || c === "routines" || c === "queue") return show(page === c ? null : c);
    if (c === "routines-open") return show("routines");
    if (c === "work") return show(null);
    if (c === "panel") {
      // ponytail: layout() can lag in this copy, so the app's own toggle decides open or closed.
      const active = find(layout(), "panel-body")?.active;
      if (!PANEL_TABS.includes(active)) run("layout.select", { stack: "panel-body", child: "brief" });
      return run("layout.toggle", { id: "panel" });
    }
    if (c === "triage") return openSession("triage", "", "/hub triage");
    if (c === "status") return hub("/hub status");
    if (c === "session") return openSession("hub", "", "/hub status");
    if (c === "next") {
      // The agents in the queue, and those whose question is in it, most urgent first: ⌘J walks it.
      const list = [...new Map(queue().map((x) => x.agent ?? x.asker).filter(Boolean).map((a) => [a.address, a])).values()];
      const peeked = shared("hub.peeked");
      const at = peeked && peeked.under === focused()?.terminal ? peeked.address : focused()?.terminal;
      const i = list.findIndex((a) => a.address === at);
      const a = list[(i + 1) % list.length];
      return a ? focusAgent(a.address) : notify({ title: "hub", body: "Nothing waits on you." });
    }
    if (c === "prs") {
      const task = data()?.tasks.find((x) => x.herdr && x.herdr === focused()?.space);
      const prs = prsOf(task);
      if (!prs.length) return notify({ title: "hub", body: task ? `${task.id} has no open PR.` : "No hub task in this space." });
      for (const pr of prs) open(pr.url);
    }
  }

  // Back on a task's space after a while: what its agent and PRs did, from what is already known.
  recap(d) {
    const space = focused()?.space;
    if (space === this.space) return;
    const now = Date.now();
    if (this.space) (this.left ??= {})[this.space] = now;
    this.space = space;
    const since = this.left?.[space];
    const task = d.tasks.find((x) => x.herdr && x.herdr === space);
    if (!task || !since || now - since < RECAP_MS) return;
    const a = agentOf(task);
    const prs = prsOf(task).map((pr) => `#${pr.number} ${CI[pr.ci]?.[0] ?? ""} ${REVIEW[pr.review]?.[0] ?? ""}`.trim());
    const state = !a ? "no agent" : a.status === "working" ? "still working" : a.status === "blocked" ? "needs your permission" : ask(a.address) ?? a.status;
    notify({ title: `${task.id}: away ${ago(now - since)}`, body: [state, ...prs].join(" · "), timeout: 8000 });
  }

  render(cx) {
    if (this.view === "rail") {
      const d = data();
      if (d) {
        // ponytail: side effects in the rail's render, which runs on every focus and state change.
        this.recap(d);
        const n = counts().needs;
        if (this.badge !== n) { this.badge = n; setBadge(n ? String(n) : null); }
      }
      return this.renderRail();
    }
    if (this.view === "spaces") return this.renderSpaces();
    if (this.view === "review") return this.renderReview(cx);
    if (this.view === "status") return this.renderStatus();
    if (this.view === "panel-rail") return this.renderPanelRail();
    if (this.view === "brief") return this.renderBrief(cx);
    if (this.view === "comments") return this.renderComments(cx);
    if (this.view === "prs") return this.renderPrs(cx);
    return this.renderPage(cx);
  }
}
Object.assign(Hub.prototype, side, pages, review, panel, routinesView);
export default Hub;
