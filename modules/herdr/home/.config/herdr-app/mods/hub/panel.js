// The right panel, Cockpit-style: an icon rail switching the panel stack between the shown task's
// Brief, its PRs' review comments, its PRs with their CI checks, and the Changes (review.js).
// Methods mixed into the Hub view.
import { div } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { theme, focused, layout, run, setShared, shared, notify } from "herdr";
import { ago, prState, commentsMessage, bulletsUnder, isTaskPr, checkSummary, jiraKeys, errorLine, activity, timeline } from "./logic.js";
import { data, agentOf, taskOfSpace, reviewComments, prChecks, say, prsOf, sh, open as openUrl } from "./data.js";
import { find } from "./side.js";
import { button, chip, link, tint, GLYPH, lines, mono } from "./ui.js";

const TABS = [["brief", "¶", "Brief"], ["comments", "✎", "Review"], ["prs", "⑂", "PRs"], ["changes", "±", "Changes"]];
export const PANEL_TABS = TABS.map(([id]) => id);
const taskHere = () => taskOfSpace(focused()?.space);
const jiraUrl = (key) => `https://doctolib.atlassian.net/browse/${key}`;

export const panel = {
  initPanel(cx) {
    this.docs = {};
    this.threads = [];
    this.sent = new Set();
    if (this.view === "brief" || this.view === "prs") cx.timer.every(15_000, (cx) => this.loadBrief(cx, true));
    // `astern timeline` slows down with thousands of runs: read only while it is what the panel shows.
    if (this.view === "brief") cx.timer.every(60_000, (cx) => {
      if (this.doc === "activity" && find(layout(), "panel-body")?.active === "brief") this.loadActivity(cx, true);
    });
    let tick = 0;
    if (this.view === "prs") cx.timer.every(15_000, (cx) => {
      const running = Object.values(this.checks ?? {}).some((c) => !c.error && checkSummary(c).running);
      if (running || ++tick % 4 === 0) this.loadChecks(cx, true);
    });
    if (this.view === "comments") cx.timer.every(60_000, (cx) => this.loadComments(cx, true));
  },

  // The task's brief, its handoff while it was on hold, and its last report.
  loadBrief(cx, again) {
    const task = taskHere();
    if (!again && this.docsFor === task?.id) return;
    this.docsFor = task?.id;
    if (!task) { this.docs = {}; return; }
    cx.spawn(async (cx) => {
      const r = await sh("astern", ["show", task.id, "--json"]).catch((e) => ({ code: 1, stderr: String(e.message ?? e) }));
      if (this.docsFor !== task.id) return;
      let docs;
      try {
        const shown = JSON.parse(r.stdout);
        docs = { brief: shown.brief, handoff: shown.on_hold?.note, report: shown.report?.text };
      } catch {
        if (again && this.docs.brief) return; // one failed poll keeps what is shown
        docs = { brief: `Could not read the brief: ${errorLine(r)}` };
      }
      this.docs = docs;
      cx.notify();
    });
  },

  // The task's life (`astern timeline`), only once asked for.
  loadActivity(cx, again) {
    const task = taskHere();
    if (!task || this.logReading || (!again && this.log?.id === task.id)) return;
    if (this.log?.id !== task.id) this.log = { id: task.id };
    const log = this.log;
    this.logReading = true;
    cx.spawn(async (cx) => {
      const r = await sh("astern", ["timeline", log.id, "--json"]).catch((e) => ({ code: 1, stderr: String(e.message ?? e) }));
      this.logReading = false;
      try {
        // Exit 2, a usage error: an astern with no `timeline`.
        if (r.code === 2) Object.assign(log, { entries: null, rows: null, old: true });
        else {
          if (r.code !== 0) throw new Error(errorLine(r));
          const entries = JSON.parse(r.stdout);
          Object.assign(log, { rows: activity(entries), entries, old: false });
        }
        log.error = null;
      } catch (e) {
        log.error = `Could not read the activity: ${String(e.message ?? e).slice(0, 200)}`;
      }
      cx.notify();
    });
  },

  // One line per actor over the same columns, scrolling sideways.
  timelineDrawing() {
    const t = theme();
    const { earlier, columns, lines: actors } = timeline(this.log.entries, Date.now());
    if (!columns.length) return [];
    const color = { work: t.working, run: t.accent, wait: t.muted };
    const tone = { failed: t.blocked, woken: t.accent };
    const cell = (px) => div().w(px).h(16).flex_none().flex().items_center().justify_center();
    const draw = (c, i) => cell(columns[i].px)
      .when(Boolean(c.bar) && !c.glyph, (el) => el.child(div().w_full().h(c.bar === "wait" ? 3 : 12).bg(c.bar === "wait" ? tint(color.wait, "55") : color[c.bar])))
      .when(Boolean(c.glyph), (el) => el.when(Boolean(c.bar), (e) => e.bg(tint(color[c.bar], "44"))).child(div().text_color(tone[c.tone] ?? t.foreground).child(c.glyph)));
    const rows = [
      h_flex().h(16).children(columns.map((c) => cell(c.px).text_size(9).text_color(t.dim).child(c.label))),
      ...actors.map((line) => h_flex().h(16).children(line.cells.map(draw))),
    ];
    return [
      ...(earlier ? [div().pb(2).text_size(11).text_color(t.dim).child(`${earlier} earlier entries are only in the list.`)] : []),
      h_flex().flex_none().gap(8).pb(8).mb(6).border_b(1).border_color(t.border).text_size(11)
        .child(v_flex().flex_none().w(52).text_color(t.muted).child(div().h(16)).children(actors.map((line) => div().h(16).child(line.name))))
        // Room under the lines for the scrollbar.
        .child(h_flex().id("tl-scroll").flex_1().min_w(0).h(92).items_start().overflow_x_scrollbar()
          .child(v_flex().flex_none().children(rows))),
    ];
  },

  activityList() {
    const t = theme();
    if (this.log?.old) return [div().text_color(t.dim).child("The activity needs astern 0.0.11.")];
    if (!this.log?.rows) return [div().text_color(this.log?.error ? t.blocked : t.dim).child(this.log?.error ?? "Loading…")];
    const icon = { turn: "▶", wait: "…", run: "↻", decision: "◇", move: "→", lesson: "✎", report: "≡", woken: "↯", pr: "⑂", end: "×" };
    // A refresh that failed keeps the rows, and says they may be old.
    const stale = this.log.error ? [div().pb(4).text_size(12).text_color(t.blocked).child(this.log.error)] : [];
    return [...stale, ...this.timelineDrawing(), ...this.log.rows.map((e) => h_flex().gap(8).items_start().py(4).text_size(12)
      .child(div().w(12).flex_none().text_color(e.failed ? t.blocked : t.dim).child(icon[e.type]))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).child(div().child(e.times > 1 ? `${e.title} ×${e.times}` : e.title))
          .when(Boolean(e.state), (el) => el.child(div().text_color(e.failed ? t.blocked : t.dim).child(e.state))))
        .when(Boolean(e.detail), (el) => el.child(e.url ? link(`act-${e.id}`, e.detail, e.url) : div().truncate().text_color(t.dim).child(e.detail))))
      .child(div().flex_none().text_color(t.dim).child(ago(Date.now() - e.at))))];
  },

  loadComments(cx, again) {
    const task = taskHere();
    if (!again && this.threadsFor === task?.id) return;
    this.threadsFor = task?.id;
    const prs = prsOf(task);
    if (!again) { this.threads = []; this.commentsError = null; }
    if (!prs.length) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      let threads = [], error = null;
      try { threads = (await Promise.all(prs.map(reviewComments))).flat(); } catch (e) { error = String(e.message ?? e); }
      if (this.threadsFor !== task.id) return;
      this.loading = false;
      this.commentsError = error;
      if (!error) this.threads = threads;
      setShared("hub.threads", { ...(shared("hub.threads") ?? {}), [task.id]: threads.filter((t) => !t.bot).length });
      cx.notify();
    });
  },

  panelHeader(task) {
    const t = theme();
    const agent = agentOf(task);
    return v_flex().p(12).gap(4).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center().text_size(11)
        .child(div().text_color(t.dim).child(task.id))
        .children(jiraKeys(task).map((k) => link(`pj-${task.id}-${k}`, k, jiraUrl(k))))
        .child(chip(task.status.replace("_", " ")))
        .child(div().flex_1())
        .child(div().text_color(agent ? t[agent.status] ?? t.dim : t.dim).child(agent ? `${GLYPH[agent.status] ?? "○"} ${agent.status}` : "no agent")))
      .child(div().font_semibold().text_size(13).child(task.title));
  },

  emptyPanel(id, text) {
    const t = theme();
    return v_flex().id(id).size_full().p(16).bg(t.chrome).text_size(12).text_color(t.dim).child(text);
  },

  // ---- the icon rail on the panel's right edge ----
  renderPanelRail() {
    const t = theme();
    const active = find(layout(), "panel-body")?.active;
    const task = taskHere();
    const badge = {
      comments: task ? shared("hub.threads")?.[task.id] ?? 0 : 0,
      prs: prsOf(task).filter((pr) => prState(pr)[1] === "blocked").length,
    };
    return v_flex().id("hub-panel-rail").size_full().py(8).gap(4).items_center().bg(t.chrome).border_l(1).border_color(t.border)
      .children(TABS.map(([id, glyph, label]) => v_flex().id(`prail-${id}`).w(38).py(5).gap(1).items_center().rounded(8).cursor_pointer()
        .bg(active === id ? t.selected : t.chrome).hover((s) => s.bg(t.hover))
        .on_click(() => (active === id ? run("layout.hide", { id: "panel" }) : run("layout.select", { stack: "panel-body", child: id })))
        .child(div().text_size(15).text_color(active === id ? t.foreground : t.muted).child(glyph))
        .child(div().text_size(9).text_color(active === id ? t.foreground : t.dim).child(label))
        .when(badge[id] > 0, (el) => el.child(div().px(5).rounded(8).text_size(9).bg(id === "prs" ? t.blocked : t.accent).text_color(t.solid_foreground).child(String(badge[id]))))))
      .child(div().flex_1())
      .child(v_flex().id("prail-close").w(38).py(5).gap(1).items_center().rounded(8).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => run("layout.hide", { id: "panel" }))
        .child(div().text_size(14).text_color(t.muted).child("✕"))
        .child(div().text_size(9).text_color(t.dim).child("⌘⌥B")));
  },

  // ---- Brief: the task's brief (and handoff) as markdown, and its activity ----
  renderBrief(cx) {
    const t = theme();
    const task = taskHere();
    this.loadBrief(cx);
    if (!task) return this.emptyPanel("hub-brief", data()?.notice ?? "No hub task in this space.");
    const docs = [["brief", "Brief"], ["handoff", "Handoff"], ["report", "Report"], ["activity", "Activity"]]
      .filter(([k]) => !["handoff", "report"].includes(k) || this.docs[k]);
    const doc = this.doc === "activity" || this.docs[this.doc] ? this.doc : "brief";
    if (doc === "activity") this.loadActivity(cx);
    return v_flex().id("hub-brief").size_full().bg(t.chrome).text_color(t.foreground)
      .child(this.panelHeader(task))
      .child(h_flex().gap(2).m(8).p(2).rounded(8).bg(t.surface).children(docs.map(([k, label]) =>
        div().id(`doc-${k}`).flex_1().py(3).rounded(6).text_size(12).cursor_pointer().text_color(doc === k ? t.foreground : t.muted)
          .bg(doc === k ? t.raised : t.surface).on_click((_e, cx) => { this.doc = k; if (k === "activity") this.loadActivity(cx, true); cx.notify(); }).child(label))))
      .child(v_flex().id("brief-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).text_size(13)
        .when(doc === "activity", (el) => el.children(this.log?.id === task.id ? this.activityList() : []))
        .when(doc !== "activity", (el) => el.child(this.docs[doc] ? TextView.markdown(`md-${task.id}-${doc}`, this.docs[doc]).selectable(true) : div().text_color(t.dim).child("No brief for this task."))));
  },

  // ---- Review: unresolved threads and review bodies on the task's PRs, sent back to its agent ----
  renderComments(cx) {
    const t = theme();
    const task = taskHere();
    this.loadComments(cx);
    if (!task) return this.emptyPanel("hub-comments", "No hub task in this space.");
    const agent = agentOf(task);
    const bots = this.threads.filter((x) => x.bot).length;
    const shown = this.threads.filter((x) => this.showBots || !x.bot);
    const send = (list, cx) => {
      if (!agent || !list.length) return;
      say(agent.address, commentsMessage(list), { task: task.id, why: "review comments" });
      for (const x of list) this.sent.add(x.id);
      notify({ title: "Comments sent", body: `${list.length} to ${task.id}'s agent`, level: "success" });
      cx.notify();
    };
    const pending = shown.filter((x) => !this.sent.has(x.id));
    const thread = (x) => v_flex().id(`th-${x.id}`).gap(6).p(10).rounded(8).bg(t.surface).border_1().border_color(this.sent.has(x.id) ? t.border : x.state === "CHANGES_REQUESTED" ? tint(t.blocked, "88") : t.border)
      .child(h_flex().gap(6).items_center().text_size(11)
        .child(link(`thpr-${x.id}`, `${x.pr.repo}#${x.pr.number}`, x.pr.url))
        .when(Boolean(x.path), (el) => el.child(mono(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`${x.path}${x.line ? `:${x.line}` : ""}`))))
        .when(!x.path, (el) => el.child(div().flex_1().child(chip((x.state ?? "review").toLowerCase().replace("_", " "), x.state === "CHANGES_REQUESTED" ? "blocked" : x.state === "APPROVED" ? "done" : "muted", true))))
        .when(Boolean(x.outdated), (el) => el.child(chip("outdated")))
        .child(div().text_color(t.dim).child(ago(Date.now() - x.comments[0].at))))
      .children(x.comments.map((c, i) => v_flex().gap(2)
        .child(div().text_size(11).font_semibold().text_color(c.bot ? t.dim : t.foreground).child(c.bot ? `${c.author} · bot` : c.author))
        .child(div().text_size(12).child(TextView.markdown(`thc-${x.id}-${i}`, c.body.length > 2000 ? `${c.body.slice(0, 2000)}…` : c.body).selectable(true)))))
      .child(h_flex().gap(6)
        .child(this.sent.has(x.id) ? chip("✓ sent", "done", true) : button(`ths-${x.id}`, "Send to agent", (cx) => send([x], cx), { primary: Boolean(agent) }))
        .child(link(`tho-${x.id}`, "Open on GitHub", x.comments.at(-1).url, t.muted)));
    return v_flex().id("hub-comments").size_full().bg(t.chrome).text_color(t.foreground)
      .child(this.panelHeader(task))
      .child(h_flex().px(12).py(8).gap(8).items_center().text_size(12).border_b(1).border_color(t.border)
        .child(div().flex_1().text_color(t.muted).child(this.loading && !this.threads.length ? "Loading…" : `${shown.length} open${bots ? ` · ${bots} from bots` : ""}`))
        .when(bots > 0, (el) => el.child(button("th-bots", this.showBots ? "Hide bots" : "Show bots", (cx) => { this.showBots = !this.showBots; cx.notify(); })))
        .child(button("th-reload", "↻", (cx) => this.loadComments(cx, true))))
      .child(v_flex().id("comments-body").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(8)
        .when(Boolean(this.commentsError), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.commentsError)))
        .when(!prsOf(task).length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No open PR for this task.")))
        .when(prsOf(task).length > 0 && !shown.length && !this.loading, (el) => el.child(div().text_size(12).text_color(t.dim).child("No open comment.")))
        .children(shown.map(thread)))
      .child(h_flex().p(10).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().text_size(12).text_color(t.muted).child(agent ? `${pending.length} not sent yet` : "No agent in this space"))
        .child(button("th-all", `➤ Send ${pending.length} to agent`, (cx) => send(pending, cx), { primary: Boolean(agent) && pending.length > 0 })));
  },

  // CI checks of the task's open PRs: every 15s while some run, else every minute.
  loadChecks(cx, again) {
    const task = taskHere();
    if (!again && this.checksFor === task?.id) return;
    this.checksFor = task?.id;
    if (!again) this.checks = {};
    const prs = prsOf(task);
    if (!prs.length) return;
    cx.spawn(async (cx) => {
      const got = await Promise.all(prs.map((pr) => prChecks(pr).then((c) => [pr.url, c], (e) => [pr.url, { error: String(e.message ?? e) }])));
      if (this.checksFor !== task.id) return;
      this.checks = Object.fromEntries(got);
      this.checksAt = Date.now();
      cx.notify();
    });
  },

  // ---- PRs: the task's open PRs, each unfolding its CI checks; merged ones; then closing the task ----
  renderPrs(cx) {
    const t = theme();
    const task = taskHere();
    this.loadBrief(cx);
    this.loadChecks(cx);
    if (!task) return this.emptyPanel("hub-prs", "No hub task in this space.");
    const d = data();
    const agent = agentOf(task);
    const open = prsOf(task, d);
    const merged = (d?.merged ?? []).filter((pr) => isTaskPr(task, pr));
    const criteria = bulletsUnder(this.docs.brief, /acceptance|criteria|definition of done/i);
    this.unfolded ??= {};
    const ICON = { fail: ["✗", "blocked"], cancel: ["⊘", "dim"], pending: ["◐", "working"], pass: ["✓", "done"], skipping: ["–", "dim"] };
    const dur = (c) => (c.startedAt && c.completedAt && c.bucket !== "pending" ? ago(Date.parse(c.completedAt) - Date.parse(c.startedAt) + 60000) : c.startedAt ? `${ago(Date.now() - Date.parse(c.startedAt))} so far` : "queued");

    const prCard = (pr) => {
      const [label, color] = prState(pr);
      const got = this.checks?.[pr.url];
      const s = got && !got.error ? checkSummary(got) : null;
      const isOpen = this.unfolded[pr.url] ?? Boolean(s && (s.n.fail || s.running));
      const counts = s ? [["fail", "failed"], ["pending", "running"], ["pass", "passed"]].filter(([k]) => s.n[k]).map(([k, w]) => div().text_color(t[ICON[k][1]]).child(`${ICON[k][0]} ${s.n[k]} ${w}`)) : [];
      const shownChecks = s ? s.list.filter((c) => this.allChecks?.[pr.url] || !["pass", "skipping"].includes(c.bucket)) : [];
      const hidden = s ? s.list.length - shownChecks.length : 0;
      return v_flex().id(`pr-${pr.url}`).rounded(8).bg(t.surface).border_1().border_color(color === "blocked" ? tint(t.blocked, "88") : t.border)
        .child(v_flex().gap(6).p(10)
          .child(h_flex().gap(8).items_start()
            .child(v_flex().flex_1().min_w(0).gap(2)
              .child(div().text_size(12.5).child(pr.title))
              .child(h_flex().gap(6).text_size(11).child(link(`prl-${pr.url}`, `${pr.repo}#${pr.number}`, pr.url)).child(lines(pr.add, pr.del))))
            .child(this.prButton(pr, agent) ?? div()))
          .child(h_flex().gap(6).items_center().child(chip(label.replace("Blocked: ", ""), color, true))))
        .child(h_flex().id(`prck-${pr.url}`).gap(10).items_center().px(10).py(6).border_t(1).border_color(t.border).cursor_pointer().text_size(11.5)
          .hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => { this.unfolded[pr.url] = !isOpen; cx.notify(); })
          .child(div().text_color(t.dim).child(isOpen ? "▾" : "▸"))
          .child(div().text_color(t.muted).child("Checks"))
          .children(got?.error ? [div().text_color(t.blocked).truncate().child(got.error)] : !got ? [div().text_color(t.dim).child("loading…")] : !s.list.length ? [div().text_color(t.dim).child("none")] : counts))
        .when(isOpen && Boolean(s), (el) => el.child(v_flex().px(10).pb(8).gap(1)
          .children(shownChecks.map((c, i) => h_flex().id(`ck-${pr.url}-${i}`).gap(8).items_center().px(4).py(3).rounded(4).cursor_pointer().text_size(11.5)
            .hover((st) => st.bg(t.hover)).on_click(() => c.link && openUrl(c.link))
            .child(div().w(12).text_color(t[ICON[c.bucket]?.[1]] ?? t.dim).child(ICON[c.bucket]?.[0] ?? "?"))
            .child(div().flex_1().min_w(0).truncate().child(c.name))
            .child(div().max_w(130).truncate().text_color(t.dim).child(c.workflow ?? ""))
            .child(div().w(70).flex_none().text_color(t.dim).child(dur(c)))))
          .when(hidden > 0 || Boolean(this.allChecks?.[pr.url]), (e) => e.child(div().id(`ckall-${pr.url}`).px(4).py(3).text_size(11).text_color(t.accent).cursor_pointer()
            .on_click((_e, cx) => { (this.allChecks ??= {})[pr.url] = !this.allChecks[pr.url]; cx.notify(); })
            .child(this.allChecks?.[pr.url] ? "Hide passed and skipped" : `Show ${hidden} passed and skipped`)))));
    };

    const running = Object.values(this.checks ?? {}).some((c) => !c.error && checkSummary(c).running);
    return v_flex().id("hub-prs").size_full().bg(t.chrome).text_color(t.foreground)
      .child(this.panelHeader(task))
      .child(h_flex().px(12).py(8).gap(8).items_center().text_size(12).border_b(1).border_color(t.border)
        .child(div().flex_1().text_color(t.muted).child(`${open.length} open · ${merged.length} merged${this.checksAt ? ` · checks ${ago(Date.now() - this.checksAt)} ago` : ""}`))
        .when(running, (el) => el.child(div().text_color(t.working).child("◐ CI running")))
        .child(button("prs-reload", "↻", (cx) => this.loadChecks(cx, true))))
      .child(v_flex().id("prs-body").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(8)
        .when(!open.length && !merged.length, (el) => el.child(div().text_size(12).text_color(t.dim).child(agent ? "No PR yet: the agent is on it." : "No PR yet.")))
        .children(open.map(prCard))
        .when(merged.length > 0, (el) => el.child(div().pt(6).text_size(11).font_semibold().text_color(t.muted).child("MERGED"))
          .children(merged.map((pr) => h_flex().gap(8).items_center().px(10).py(6).rounded(8).bg(t.surface).text_size(12)
            .child(div().text_color(t.done).child("✓"))
            .child(div().flex_1().min_w(0).truncate().child(pr.title))
            .child(link(`prm-${pr.url}`, `${pr.repo}#${pr.number}`, pr.url))
            .child(div().text_size(11).text_color(t.dim).child(ago(Date.now() - pr.mergedAt))))))
        .child(h_flex().mt(6).gap(8).items_center().px(10).py(8).rounded(8).border_1().border_color(t.border)
          .child(div().flex_1().text_size(12.5).child(open.length ? "Close the task, once the PRs are merged" : "Close the task"))
          .child(this.doneButton(task, !open.length && merged.length > 0)))
        .when(criteria.length > 0, (el) => el
          .child(div().pt(10).text_size(11).font_semibold().text_color(t.muted).child("ACCEPTANCE CRITERIA (FROM THE BRIEF)"))
          .children(criteria.map((c) => h_flex().gap(8).items_start().text_size(12).child(div().text_color(t.dim).child("○")).child(div().flex_1().min_w(0).child(c))))));
  },
};
