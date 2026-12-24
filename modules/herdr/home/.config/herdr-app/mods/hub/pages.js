// The center pages, shown in place of the work: Queue (what waits on me), Tasks (a Kanban), and Routines (routines.js). Methods mixed into the Hub view.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextView } from "gpui-base";
import { theme, run, notify, shared, terminals, readTextFile } from "herdr";
import { prState, prActions, columnOf, jiraKeys, costText, ago, defineLabel, swapDraft, turnOf, QUEUE_KINDS, taskOfPr, WAKE_WHY, lessonsPrompt } from "./logic.js";
import { data, agentOf, taskOfSpace, prsOf, hub, say, sh, focusAgent, queue, ask, dismiss, handoffFile, addTask, define, moveReady, editBrief, hasBrief, answerRepo,
  answerDecision, withdrawDecision, learnLesson, closeTask, closeWarning, runAgain, forget, startTask, dropTask, isStarting,
  boardSessions, openSession, endSession } from "./data.js";
import { chip, button, link, tint, GLYPH, heading } from "./ui.js";

const STATUS = { captured: ["Captured", "muted"], ready: ["Ready", "accent"], in_progress: ["In progress", "working"],
  review: ["Review", "done"], merged: ["Merged", "done"], on_hold: ["On hold", "dim"], done: ["Done", "dim"] };
// A lessons' question is asked again with each typed one: its row, ticks and draft follow the task, not the question.
const rowId = (d) => (d.key === "keep" ? `keep-${d.task}` : d.id);
const jiraUrl = (key) => `https://doctolib.atlassian.net/browse/${key}`;

export const pages = {
  renderPage(cx) {
    const t = theme();
    if (shared("hub.page") === "queue") return this.renderQueue(cx);
    if (shared("hub.page") === "routines") return v_flex().id("hub-page-routines").size_full().bg(t.background).rounded(10).border_1()
      .border_color(t.border).text_color(t.foreground).text_size(13).child(this.renderRoutines());
    return v_flex().id("hub-page-tasks").size_full().overflow_y_scrollbar().px(28).py(22).gap(4)
      .bg(t.background).rounded(10).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(this.renderTasks())
      .when((data()?.errors ?? []).length > 0, (el) => el.child(div().pt(12).text_size(11).text_color(t.blocked).child(data().errors.join(" · "))));
  },

  pageHeader(title, sub, right) {
    const t = theme();
    return h_flex().items_center().gap(12).pb(8)
      .child(v_flex().flex_1().child(div().text_size(20).font_semibold().child(title)).child(div().text_size(12).text_color(t.muted).child(sub)))
      .child(right ?? div());
  },

  initPages() {
    const filter = (placeholder) => {
      const input = InputState.new({ placeholder });
      input.on("change", (_e, cx) => cx.notify());
      return input;
    };
    this.filters = { tasks: filter("Filter tasks… an id, a ticket, a title") };
    this.addInput = InputState.new({ placeholder: "New task… a line, a ticket key or a link" });
    this.addInput.on("submit", () => {
      const text = this.addInput.value().trim();
      if (!text) return;
      this.addInput.set_value("");
      addTask(text).then((added) => added || this.addInput.set_value(text));
    });
    // Why the card whose Drop is armed is dropped.
    this.reasonInput = InputState.new({ placeholder: "Why? (optional)" });
    // The free answer of the unfolded question, and what is ticked on the several-choice ones.
    this.answerInput = InputState.new({ placeholder: "Type an answer… (Enter)" });
    this.drafts = {};
    this.picks = {};
    this.answerInput.on("submit", () => {
      const text = this.answerInput.value().trim();
      const asked = this.qDecision;
      if (!text || !asked) return;
      const sent = asked.key === "repo" ? answerRepo(asked, text, { free: true }) : answerDecision(asked, [text], { free: true });
      sent.then((ok) => ok && this.qDecision?.id === asked.id && this.answerInput.set_value(""));
    });
    // A lesson of my own, on the unfolded lessons' question.
    this.lessonInput = InputState.new({ placeholder: "Add a lesson of my own… (Enter)" });
    this.lessonDrafts = {};
    this.lessonInput.on("submit", () => {
      const text = this.lessonInput.value().trim();
      const row = this.qOpen;
      const asked = data()?.decisions?.find((d) => d.state === "open" && d.key === "keep" && rowId(d) === row);
      if (!text || !asked || this.learning) return;
      this.learning = true;
      learnLesson(asked, text).finally(() => (this.learning = false)).then((mine) => {
        if (mine === null) return;
        (this.picks[row] ??= new Set()).add(mine);
        delete this.lessonDrafts[row];
        // Also redraws the row with its tick.
        this.lessonInput.set_value(this.qOpen === row ? "" : this.lessonInput.value());
      });
    });
  },

  filterInput(key) {
    const t = theme();
    return Input.new(this.filters[key]).h(32).px(10).rounded(8).border_1().border_color(t.input).bg(t.surface).text_size(12.5);
  },
  filterText(key) {
    return (this.filters?.[key]?.value() ?? "").toLowerCase();
  },

  // What one of my PRs needs, as a button: Merge (two clicks), or the fix sent to the task's agent.
  prButton(pr, agent) {
    const action = prState(pr)[2];
    const armed = this.armed === pr.url;
    if (action === "Merge") return button(`merge-${pr.url}`, armed ? "Confirm merge" : "Merge", async (cx) => {
      if (!armed) { this.armed = pr.url; cx.notify(); return; }
      this.armed = null;
      const r = await sh("gh", ["pr", "merge", pr.url, "--squash", "--delete-branch"]);
      notify({ title: r.code ? `Merge failed: ${pr.repo}#${pr.number}` : `Merged ${pr.repo}#${pr.number}`, body: (r.code ? r.stderr : r.stdout).trim().slice(0, 200), level: r.code ? "error" : "success" });
      run("hub.refresh");
    }, { danger: armed, primary: !armed });
    return action && agent ? button(`act-${pr.url}`, action, () => say(agent.address, prActions([pr]).find(([l]) => l === action)?.[1] ?? action,
      { task: (taskOfSpace(agent.space) ?? taskOfPr(data(), pr))?.id, why: WAKE_WHY[action] })) : null;
  },

  // Ends a board session, two clicks.
  endButton(address, id) {
    const armed = this.armed === id;
    return button(id, armed ? "Confirm end" : "End", (cx) => {
      if (!armed) { this.armed = id; return cx.notify(); }
      this.armed = null;
      endSession(address);
    }, { danger: armed });
  },

  // The live board sessions: kind and task, state, Open, End.
  renderSessions(list) {
    const t = theme();
    const STATE = { working: ["working", "working"], blocked: ["needs your permission", "blocked"], done: ["finished", "done"],
      idle: ["idle", "idle"], unknown: ["state unknown", "dim"] };
    return h_flex().flex_wrap().gap(8).items_center()
      .child(div().text_size(11).text_color(t.dim).child("Sessions"))
      .children(list.map((a) => {
        const turn = a.status === "working" || a.status === "blocked" ? null : turnOf(ask(a.address));
        const [state, color] = turn === "ask" ? ["asks you", "blocked"] : turn === "stuck" ? ["stuck", "blocked"] : STATE[a.status];
        return h_flex().gap(6).items_center().px(10).py(4).rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(12)
          .child(div().child(a.title))
          .child(div().text_size(11).text_color(t[color] ?? t.dim).child(state))
          .child(button(`so-${a.address}`, "Open", () => focusAgent(a.address)))
          .child(this.endButton(a.address, `se-${a.address}`));
      }));
  },

  // Define, or Try again: writes over the brief, so a task that has one takes a second click.
  defineButton(x, label) {
    const key = `def-${x.id}`;
    const armed = this.armed === key;
    return button(key, armed ? "Replace the brief?" : label, (cx) => {
      if (armed) {
        this.armed = null;
        define(x.id);
        return cx.notify();
      }
      if (this.readingBrief) return;
      this.readingBrief = true;
      cx.spawn(async (cx) => {
        if (await hasBrief(x.id).finally(() => (this.readingBrief = false))) this.armed = key;
        else define(x.id);
        cx.notify();
      });
    }, { danger: armed, primary: !armed && label === "Try again" });
  },

  // Done, two clicks (the board and the PRs panel): the first says what closing would leave behind, the second
  // waits for that check, then closes (data.closeTask).
  doneButton(x, primary = false) {
    const armed = this.armed === x.id;
    const warning = armed ? this.warnings?.[x.id] : "";
    const label = !armed ? "Done" : warning === undefined ? "Checking…" : warning ? `Done? ${warning}` : "Confirm done";
    return button(`close-${x.id}`, label, (cx) => {
      if (!armed) {
        this.armed = x.id;
        delete (this.warnings ??= {})[x.id];
        cx.spawn(async (cx) => { this.warnings[x.id] = await closeWarning(x); cx.notify(); });
        return cx.notify();
      }
      if (warning === undefined) return;
      this.armed = null;
      closeTask(x);
    }, { danger: armed, primary: !armed && primary });
  },

  // What a closed task was, under its lessons: its last report, else its brief.
  loadReport(cx, id) {
    this.reports ??= {};
    if (id in this.reports) return;
    cx.spawn(async (cx) => {
      const shown = await sh("astern", ["show", id, "--json"]).then((r) => JSON.parse(r.stdout)).catch(() => null);
      if (shown) this.reports[id] = shown.report?.text || shown.brief || "";
      cx.notify();
    });
  },

  // ---- Queue: what waits on me, most urgent first (logic.queueOf). An agent's row unfolds its handoff: all it
  // said when its turn ended, saved by the Stop hook (herdr-turn.sh), which stamps the terminal's hub.handoff label.
  renderQueue(cx) {
    const t = theme();
    const items = queue();
    const stamp = (a) => terminals().find((x) => x.address === a.address)?.labels?.["hub.handoff"];
    this.handoffs ??= {};
    for (const a of items.map((x) => x.agent).filter(Boolean)) {
      const key = `${a.address}@${stamp(a)}`;
      if (!stamp(a) || key in this.handoffs) continue;
      this.handoffs[key] = "";
      cx.spawn(async (cx) => { this.handoffs[key] = (await readTextFile(handoffFile(a.address)).catch(() => null))?.trim() ?? ""; cx.notify(); });
    }
    const KIND = { blocked: ["✋", "Blocked on a permission", "blocked"], stuck: ["⛔", "Stuck", "blocked"], ask: ["?", "Questions", "blocked"],
      failed: ["⚠", "Failed runs", "blocked"], decision: ["◇", "Decisions", "blocked"], merge: ["⇡", "Ready to merge", "done"], review: ["✎", "To review", "accent"], done: ["✓", "Finished, not seen yet", "done"] };
    // The line that sums it up: the question, else the handoff's "Done" line, else its last line.
    const gist = (a, text) => {
      if (a.status === "blocked") return terminals().find((x) => x.address === a.address)?.report?.msg || "Needs your permission";
      const label = ask(a.address);
      if (label && !label.startsWith("✓")) return label.replace(/^(❓|⛔) ?/u, "");
      const ls = (text ?? "").split("\n").map((l) => l.replace(/\*\*/g, "").replace(/^[-*>#\s]+/, "").trim()).filter(Boolean);
      return ls.find((l) => /^(done|fait)\b/i.test(l)) ?? ls.at(-1) ?? "Finished its turn";
    };
    const row = (x) => {
      const [glyph, , color] = KIND[x.kind];
      const id = x.agent?.address ?? x.pr.url;
      const unfolded = this.qOpen === id;
      const text = x.agent ? this.handoffs[`${x.agent.address}@${stamp(x.agent)}`] : null;
      const head = h_flex().id(`q-${id}`).gap(10).items_center().px(12).py(8).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.qOpen = unfolded ? null : id; cx.notify(); })
        .child(div().w(14).flex_none().text_color(t[color]).child(glyph))
        .child(div().w(220).flex_none().truncate().font_semibold().child(x.agent ? x.agent.space_name ?? x.agent.address : `${x.pr.repo}#${x.pr.number}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(x.agent ? gist(x.agent, text) : x.pr.title))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(x.since ? ago(Date.now() - x.since) : ""))
        .child(x.agent
          ? h_flex().gap(6).child(button(`qo-${id}`, "Open", () => focusAgent(x.agent.address), { primary: true }))
            .child(button(`qd-${id}`, "✕", (cx) => { dismiss(x.agent); cx.notify(); }))
            .when(Boolean(x.agent.session), (el) => el.child(this.endButton(x.agent.address, `qend-${id}`)))
          : h_flex().gap(6).child(link(`ql-${id}`, "GitHub", x.pr.url)).child(this.prButton(x.pr, null) ?? div()));
      return v_flex().rounded(8).border_1().border_color(unfolded ? tint(t[color], "88") : t.border).bg(t.surface).overflow_hidden()
        .child(head)
        .when(unfolded && Boolean(text), (el) => el.child(div().px(14).py(10).border_t(1).border_color(t.border).text_size(12.5)
          .child(TextView.markdown(`qh-${id}-${stamp(x.agent)}`, text).selectable(true))))
        .when(unfolded && x.agent && !text, (el) => el.child(div().px(14).py(8).border_t(1).border_color(t.border).text_size(12).text_color(t.dim)
          .child("No handoff saved for this turn.")));
    };
    // A question's options: buttons, or lines to tick then send. Their words are only shown or sent back.
    const choices = (decision, id) => {
      const send = (answers) => (decision.key === "repo" ? answerRepo(decision, answers[0]) : answerDecision(decision, answers));
      const picked = (this.picks[rowId(decision)] ??= new Set());
      const ticked = () => decision.options.filter((o) => picked.has(o));
      const left = decision.key === "keep" ? (data()?.lessons?.[decision.task] ?? 0) - decision.options.length : 0;
      const drop = decision.key === "repo" ? null : button(`qw-${id}`, "Dismiss", () => withdrawDecision(decision));
      if (!decision.multi) return h_flex().flex_wrap().gap(6).px(36).pb(8)
        .children(decision.options.map((o, i) => button(`qa-${id}-${i}`, o, () => send([o]))))
        .when(Boolean(drop), (el) => el.child(drop));
      return v_flex().gap(4).px(36).pb(8)
        .children(decision.options.map((o, i) => h_flex().id(`qa-${id}-${i}`).gap(8).items_start().cursor_pointer().text_size(12.5)
          .on_click((_e, cx) => { cx.stop_propagation(); if (!picked.delete(o)) picked.add(o); cx.notify(); })
          .child(div().flex_none().child(picked.has(o) ? "☑" : "☐"))
          .child(div().flex_1().min_w(0).child(o))))
        .when(left > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(`${left} more lesson${left > 1 ? "s" : ""} left out`)))
        .child(h_flex().gap(6).pt(2)
          .child(button(`qk-${id}`, `Send ${ticked().length}`, () => ticked().length && send(ticked()), { primary: true }))
          .when(decision.key === "keep", (el) => el.child(button(`qi-${id}`, "Explain", () => openSession("lessons", decision.task, lessonsPrompt(decision.task)))))
          .child(drop ?? div()));
    };
    // A run that failed: its last line, to run again. The lessons it was to store stay here, selectable.
    const failedRow = ({ followup: f }) => {
      const id = `${f.task}-${f.name}-${f.why}`;
      const unfolded = this.qOpen === id;
      return v_flex().rounded(8).border_1().border_color(unfolded ? tint(t.blocked, "88") : t.border).bg(t.surface).overflow_hidden()
        .child(h_flex().id(`q-${id}`).gap(10).items_center().px(12).py(8).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.qOpen = unfolded ? null : id; cx.notify(); })
          .child(div().w(14).flex_none().text_color(t.blocked).child("⚠"))
          .child(div().w(220).flex_none().truncate().font_semibold().child(`${f.task} ${f.name}`))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(f.summary))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(ago(Date.now() - f.at)))
          .child(h_flex().gap(6)
            .child(button(`qg-${id}`, "Run again", () => runAgain(f), { primary: true }))
            .child(button(`qx-${id}`, "✕", (cx) => { forget(f); cx.notify(); }))))
        .when(unfolded, (el) => el.child(div().px(14).py(10).border_t(1).border_color(t.border).text_size(12.5)
          .child(TextView.markdown(`qf-${id}`, "```\n" + [f.summary, ...(f.lessons ?? []).map((l) => `- ${l}`)].join("\n") + "\n```").selectable(true))));
    };
    // A task's row: a brief to review, or a question on it (astern's words are only ever shown or sent back as an answer).
    const taskRow = (x) => {
      const [glyph, , color] = KIND[x.kind];
      const { task, decision } = x;
      const id = decision ? rowId(decision) : task.id;
      const unfolded = this.qOpen === id;
      const learns = decision?.key === "keep" && data()?.lessons?.[decision.task] !== undefined;
      const head = h_flex().id(`q-${id}`).gap(10).items_center().px(12).py(8).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          const next = unfolded ? null : decision;
          this.answerInput.set_value(swapDraft(this.drafts, this.qDecision?.id, this.answerInput.value(), next?.id));
          this.lessonInput.set_value(swapDraft(this.lessonDrafts, this.qDecision && rowId(this.qDecision), this.lessonInput.value(), unfolded ? null : id));
          this.qOpen = unfolded ? null : id;
          this.qDecision = next;
          if (next?.key === "keep") this.loadReport(cx, next.task);
          cx.notify();
        })
        .child(div().w(14).flex_none().text_color(t[color]).child(glyph))
        .child(div().w(220).flex_none().truncate().font_semibold().child(`${task.id} ${task.title}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(decision ? decision.question : [...task.repos, task.branch].filter(Boolean).join(" · ")))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(x.since ? ago(Date.now() - x.since) : ""))
        .when(!decision, (el) => el.child(h_flex().gap(6)
          .child(button(`qr-${id}`, "Ready", () => moveReady(task.id)))
          .child(button(`qs-${id}`, "Start", () => moveReady(task.id, { start: true }), { primary: true }))
          .child(button(`qe-${id}`, "Edit", () => editBrief(task.id)))));
      return v_flex().rounded(8).border_1().border_color(unfolded ? tint(t[color], "88") : t.border).bg(t.surface).overflow_hidden()
        .child(head)
        .when(Boolean(decision), (el) => el.child(choices(decision, id)))
        .when(unfolded && Boolean(decision?.body), (el) => el.child(div().px(36).pb(8).text_size(12).text_color(t.muted).child(decision.body)))
        .when(unfolded && Boolean(decision?.text), (el) => el.child(div().px(36).pb(10)
          .child(Input.new(this.answerInput).h(30).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12))))
        .when(unfolded && learns, (el) => el.child(div().px(36).pb(10)
          .child(Input.new(this.lessonInput).h(30).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12))))
        .when(unfolded && decision?.key === "keep" && Boolean(this.reports?.[task.id]), (el) => el.child(div().px(36).py(10).border_t(1).border_color(t.border).text_size(12.5)
          .child(TextView.markdown(`qc-${id}`, this.reports[task.id]).selectable(true))))
        .when(unfolded && !decision, (el) => el.child(div().px(14).py(10).border_t(1).border_color(t.border).text_size(12.5)
          .child(TextView.markdown(`qb-${id}`, task.brief || "No brief.").selectable(true))));
    };
    const next = items.find((x) => x.agent);
    return v_flex().id("hub-page-queue").size_full().overflow_y_scrollbar().px(28).py(22).gap(4)
      .bg(t.background).rounded(10).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(this.pageHeader("Queue", items.length ? `${items.length} waiting on you · most urgent first, oldest first in each · ⌘J walks it` : "Nothing waits on you.",
        next ? button("q-next", "Open next", () => focusAgent(next.agent.address), { primary: true, key: "⌘J" }) : null))
      .children(QUEUE_KINDS.map((k) => [k, items.filter((x) => x.kind === k)]).filter(([, l]) => l.length).map(([k, l]) =>
        v_flex().gap(6).child(heading(KIND[k][1], l.length)).children(l.map((x) => (x.followup ? failedRow(x) : x.task ? taskRow(x) : row(x))))));
  },

  // ---- Tasks: the hub tasks as a Kanban board, left to right the way a task moves ----
  renderTasks() {
    const t = theme();
    const d = data() ?? { tasks: [], done: [], mine: [], merged: [] };
    const q = this.filterText("tasks");
    const match = (x) => !q || `${x.id} ${x.title} ${jiraKeys(x).join(" ")} ${x.waiting_on ?? ""}`.toLowerCase().includes(q);
    const started = (x) => ["in_progress", "on_hold"].includes(x.status);
    const columns = ["captured", "ready", "in_progress", "review", "merged", "on_hold", ...(this.showDone ? ["done"] : [])];
    const byCol = Object.fromEntries(columns.map((c) => [c, []]));
    for (const x of d.tasks.filter(match)) byCol[columnOf(d, x)]?.push(x);
    if (this.showDone) byCol.done = d.done.filter(match);

    const sessions = boardSessions();
    const card = (x, col) => {
      const agent = agentOf(x);
      const armed = this.armed === x.id;
      const prs = col === "done" ? [] : prsOf(x, d);
      const again = defineLabel(x, d.old);
      const starting = x.status === "ready" && isStarting(x.id);
      const spec = x.status === "captured" && sessions.some((a) => a.session === "spec" && a.task === x.id);
      const specButton = () => button(`spec-${x.id}`, "Spec", () => openSession("spec", x.id, `Spec ${x.id} with the hub skill`));
      const action = spec ? specButton()
        : col === "done" || starting || x.definition === "running" || x.definition === "failed" ? null
        : agent ? button(`open-${x.id}`, "Open", () => focusAgent(agent.address))
        : x.status === "ready" ? button(`start-${x.id}`, "Start", (cx) => { cx.spawn(async (cx) => { await startTask(x.id); cx.notify(); }); cx.notify(); }, { primary: true })
        : x.status === "captured" ? specButton()
        : x.status === "on_hold" ? button(`resume-${x.id}`, "Resume", () => hub(`/hub resume ${x.id}`))
        : null;
      // Finish (started) or drop (not started): first click arms, second runs it.
      const close = col === "done" || starting ? null : started(x) ? this.doneButton(x) : button(`close-${x.id}`, armed ? "Confirm drop" : "Drop", (cx) => {
        if (!armed) { this.armed = x.id; this.reasonInput.set_value(""); cx.notify(); return; }
        this.armed = null;
        dropTask(x, this.reasonInput.value());
      }, { danger: armed });
      return v_flex().id(`card-${x.id}`).gap(6).p(10).rounded(8).bg(t.surface).border_1()
        .border_color(agent?.status === "blocked" ? t.blocked : t.border).hover((s) => s.border_color(t.input))
        .child(h_flex().gap(6).items_center()
          .child(div().text_size(11).text_color(t.dim).child(x.id))
          .children(jiraKeys(x).map((k) => link(`kj-${x.id}-${k}`, k, jiraUrl(k))))
          .child(div().flex_1())
          .when(x.cost_usd != null, (el) => el.child(div().text_size(11).text_color(t.dim).child(costText(x.cost_usd))))
          .when(Boolean(agent), (el) => el.child(div().text_size(12).text_color(t[agent.status] ?? t.dim).child(GLYPH[agent.status] ?? "○"))))
        .child(div().text_size(12.5).text_color(col === "done" ? t.dim : t.foreground).child(x.title))
        .when(spec, (el) => el.child(div().text_size(11).text_color(t.working).child("spec session live")))
        .when(starting, (el) => el.child(div().text_size(11).text_color(t.working).child("starting…")))
        .when(armed && Boolean(close) && !started(x), (el) => el.child(Input.new(this.reasonInput).h(28).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12)))
        .when(x.definition === "running", (el) => el.child(div().text_size(11).text_color(t.working).child("defining…")))
        .when(x.definition === "failed", (el) => el.child(div().text_size(11).text_color(t.blocked).child("definition failed")))
        .when(x.definition === "done", (el) => el
          .child(div().text_size(11).text_color(t.dim).truncate().child([...x.repos, x.branch].filter(Boolean).join(" · ")))
          .child(div().text_size(11).text_color(t.muted).truncate().child(x.brief?.split("\n").find((l) => l.trim() && !l.startsWith("#")) ?? "")))
        .when(col === "on_hold" && Boolean(x.waiting_on), (el) => el.child(div().text_size(11).text_color(t.dim).child(`⏸ ${x.waiting_on}`)))
        .children(prs.map((pr) => h_flex().flex_wrap().gap(4).items_center()
          .child(link(`kp-${pr.url}`, `#${pr.number}`, pr.url))
          .child(chip(prState(pr)[0].replace("Blocked: ", ""), prState(pr)[1], true))))
        .when(Boolean(action || close), (el) => el.child(h_flex().flex_wrap().gap(6).pt(2)
          .when(Boolean(action), (e) => e.child(action))
          .when(Boolean(again), (e) => e.child(this.defineButton(x, again)))
          .when(x.status === "in_progress", (e) => e.child(button(`hold-${x.id}`, "Hold", () => hub(`/hub hold ${x.id}`))))
          .child(div().flex_1())
          .when(Boolean(close), (e) => e.child(close))));
    };

    return v_flex().gap(8).size_full()
      .child(this.pageHeader("Tasks", `${d.tasks.length} open · ${byCol.in_progress.length} in progress · ${byCol.review.length} in review`,
        h_flex().gap(8)
          .child(button("tasks-triage", "Triage", () => openSession("triage", "", "/hub triage")))
          .child(button("tasks-showdone", this.showDone ? "Hide done" : "Show done", (cx) => { this.showDone = !this.showDone; cx.notify(); }))))
      .when(Boolean(d.notice), (el) => el.child(div().p(8).rounded(8).bg(tint(t.blocked, "22")).text_color(t.blocked).text_size(12).child(d.notice ?? "")))
      .when(sessions.length > 0, (el) => el.child(this.renderSessions(sessions)))
      .child(h_flex().gap(8)
        .child(div().flex_1().child(this.filterInput("tasks")))
        .child(div().flex_1().child(Input.new(this.addInput).h(32).px(10).rounded(8).border_1().border_color(t.input).bg(t.surface).text_size(12.5))))
      .child(h_flex().id("kanban").flex_1().min_h(0).gap(10).overflow_x_scrollbar().pt(6)
        .children(columns.filter((c) => byCol[c].length || ["ready", "in_progress", "review"].includes(c)).map((c) => {
          const [label, color] = STATUS[c] ?? [c, "muted"];
          return v_flex().id(`col-${c}`).w(260).h_full().flex_none().gap(8).p(8).rounded(10).bg(tint(t.raised, "80"))
            .child(h_flex().gap(8).items_center().px(4).py(2)
              .child(div().w(8).h(8).rounded(4).bg(t[color] ?? t.muted))
              .child(div().text_size(12).font_semibold().child(label))
              .child(div().text_size(11).text_color(t.dim).child(String(byCol[c].length))))
            .child(v_flex().id(`colbody-${c}`).flex_1().min_h(0).gap(8).overflow_y_scrollbar()
              .children(byCol[c].map((x) => card(x, c))));
        })));
  },
};
