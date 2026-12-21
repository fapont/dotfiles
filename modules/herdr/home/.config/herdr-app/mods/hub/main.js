// The /hub cockpit in the Herdr app. One mod, several copies by props.view:
//   rail     sidebar top: Tasks / Work, with counts. Owns the data: fetches
//            ~/.hub and GitHub every minute, wakes agents whose PR broke, keeps the Dock badge,
//            reads blocked agents' dialog options, and takes the hub.* keys and palette entries.
//   spaces   sidebar: every space (click to switch), its agents, and what they ask me, answerable in place
//   page     center: Tasks (a Kanban) (layout stack "center", in place of the work)
//   review   right panel: the shown agent's diff, commented line by line, sent back as one review
//   status   status bar: need you / working / done / idle
//   panel-rail, brief, comments, prs   the right panel (panel.js): the shown task's brief, its
//            PRs' review comments sent back to its agent, its PRs and their CI checks
import { View } from "gpui-kit";
import { agents, focused, setShared, shared, setBadge, notify, props, checking, window, nextCommand, layout, run, hc as hcRun } from "herdr";
import { isTaskPr, prActions, breaks, parseOptions, ago } from "./logic.js";
import { resolveBins, fetchData, data, needs, ask, agentOf, prsOf, say, hub, show, focusAgent, open } from "./data.js";
import { CI, REVIEW } from "./ui.js";
import { side, centerPage, counts, find } from "./side.js";
import { pages } from "./pages.js";
import { review } from "./review.js";
import { panel, PANEL_TABS } from "./panel.js";

const REFRESH_MS = 60_000;
// A recap when coming back to a task's space after this long.
const RECAP_MS = 15 * 60_000;

class Hub extends View {
  init(p, cx) {
    this.view = props()?.view ?? p?.view ?? "page";
    if (this.view === "review") this.initReview(cx);
    if (this.view === "spaces") this.initReplies();
    if (this.view === "page") this.initPages();
    if (["brief", "comments", "prs"].includes(this.view)) this.initPanel(cx);
    if (this.view !== "rail" || checking()) return;
    setShared("hub.opts", {}); // re-read dialogs with this build's parser
    // The tab bar (mod tabs) only keeps the side panel open on the tabs listed here, and the welcome left it empty.
    setShared("workspace.panels", PANEL_TABS);
    this.refresh(cx);
    cx.timer.every(REFRESH_MS, (cx) => window()?.visible !== false && this.refresh(cx));
    cx.timer.every(2_000, (cx) => this.readOptions(cx));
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
      if (!shared("hub.bin")) await resolveBins().catch(() => {});
      const d = await fetchData();
      // GitHub failed (a 502, offline): keep what it said last time rather than empty lists.
      const prev = data();
      if (d.gh === false && prev) Object.assign(d, { mine: prev.mine, merged: prev.merged, week: prev.week, reviews: prev.reviews });
      this.wake(d);
      setShared("hub.data", d);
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

  // Tells each started task's agent about a PR that just broke, once per transition.
  wake(d) {
    let prev = null;
    try { prev = JSON.parse(localStorage.getItem("hub.prs") ?? "null"); } catch {}
    for (const t of d.tasks) {
      const a = agentOf(t);
      if (!a) continue;
      for (const pr of d.mine.filter((pr) => isTaskPr(t, pr))) {
        const kind = breaks(prev, pr);
        const text = kind && prActions([pr]).find(([label]) => label === kind)?.[1];
        if (!text) continue;
        say(a.address, text);
        notify({ title: `${t.id}: ${kind}`, body: `${pr.repo}#${pr.number}: ${t.id}'s agent is on it`, level: "warning", action: { name: "agent.focus", args: { terminal: a.address } } });
      }
    }
    try { localStorage.setItem("hub.prs", JSON.stringify(Object.fromEntries(d.mine.map((pr) => [pr.url, { ci: pr.ci, review: pr.review }])))); } catch {}
  }

  command(c) {
    const page = centerPage();
    if (c === "tasks" || c === "todo") return show(page ? null : "tasks");
    if (c === "work") return show(null);
    if (c === "panel") {
      // ponytail: layout() can lag in this copy, so the app's own toggle decides open or closed.
      const active = find(layout(), "panel-body")?.active;
      if (!PANEL_TABS.includes(active)) run("layout.select", { stack: "panel-body", child: "brief" });
      return run("layout.toggle", { id: "panel" });
    }
    if (c === "triage") return hub("/hub triage");
    if (c === "status") return hub("/hub status");
    if (c === "session") {
      const a = agents().find((a) => a.space_name === "hub" && a.app === "claude-code");
      return a ? focusAgent(a.address) : hub("/hub status");
    }
    if (c === "next") {
      const list = needs();
      const i = list.findIndex((a) => a.address === focused()?.terminal);
      const a = list[(i + 1) % list.length];
      return a ? focusAgent(a.address) : notify({ title: "hub", body: "Nothing needs you." });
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
    return this.renderPage();
  }
}
Object.assign(Hub.prototype, side, pages, review, panel);
export default Hub;
