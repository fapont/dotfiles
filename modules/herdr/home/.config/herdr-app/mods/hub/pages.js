// The center pages, shown in place of the work: Tasks (a Kanban), and Routines (routines.js). Methods mixed into the Hub view.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { theme, run, notify, shared } from "herdr";
import { prState, prActions, columnOf, jiraKeys, costText } from "./logic.js";
import { data, agentOf, prsOf, hub, say, sh, focusAgent } from "./data.js";
import { chip, button, link, tint, GLYPH } from "./ui.js";

const STATUS = { captured: ["Captured", "muted"], ready: ["Ready", "accent"], in_progress: ["In progress", "working"],
  review: ["Review", "done"], merged: ["Merged", "done"], on_hold: ["On hold", "dim"], done: ["Done", "dim"] };
const jiraUrl = (key) => `https://doctolib.atlassian.net/browse/${key}`;

export const pages = {
  renderPage() {
    const t = theme();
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
    this.addInput = InputState.new({ placeholder: "New task… (becomes /hub add)" });
    this.addInput.on("submit", () => {
      const text = this.addInput.value().trim();
      if (!text) return;
      hub(`/hub add ${text}`);
      this.addInput.set_value("");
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
    return action && agent ? button(`act-${pr.url}`, action, () => say(agent.address, prActions([pr]).find(([l]) => l === action)?.[1] ?? action)) : null;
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

    const card = (x, col) => {
      const agent = agentOf(x);
      const armed = this.armed === x.id;
      const prs = col === "done" ? [] : prsOf(x, d);
      const action = col === "done" ? null
        : agent ? button(`open-${x.id}`, "Open", () => focusAgent(agent.address))
        : x.status === "ready" ? button(`start-${x.id}`, "Start", () => hub(`/hub start ${x.id}`), { primary: true })
        : x.status === "captured" ? button(`spec-${x.id}`, "Spec", () => hub(`Spec ${x.id} with the hub skill`))
        : x.status === "on_hold" ? button(`resume-${x.id}`, "Resume", () => hub(`/hub resume ${x.id}`))
        : null;
      // Finish (started) or drop (not started): first click arms, second runs it.
      const close = col === "done" ? null : button(`close-${x.id}`, armed ? (started(x) ? "Confirm done" : "Confirm drop") : started(x) ? "Done" : "Drop", (cx) => {
        if (!armed) { this.armed = x.id; cx.notify(); return; }
        this.armed = null;
        hub(started(x) ? `/hub done ${x.id}` : `/hub drop ${x.id}`);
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
        .when(col === "on_hold" && Boolean(x.waiting_on), (el) => el.child(div().text_size(11).text_color(t.dim).child(`⏸ ${x.waiting_on}`)))
        .children(prs.map((pr) => h_flex().flex_wrap().gap(4).items_center()
          .child(link(`kp-${pr.url}`, `#${pr.number}`, pr.url))
          .child(chip(prState(pr)[0].replace("Blocked: ", ""), prState(pr)[1], true))))
        .when(Boolean(action || close), (el) => el.child(h_flex().gap(6).pt(2)
          .when(Boolean(action), (e) => e.child(action))
          .when(x.status === "in_progress", (e) => e.child(button(`hold-${x.id}`, "Hold", () => hub(`/hub hold ${x.id}`))))
          .child(div().flex_1())
          .when(Boolean(close), (e) => e.child(close))));
    };

    return v_flex().gap(8).size_full()
      .child(this.pageHeader("Tasks", `${d.tasks.length} open · ${byCol.in_progress.length} in progress · ${byCol.review.length} in review`,
        h_flex().gap(8)
          .child(button("tasks-triage", "Triage", () => hub("/hub triage")))
          .child(button("tasks-showdone", this.showDone ? "Hide done" : "Show done", (cx) => { this.showDone = !this.showDone; cx.notify(); }))))
      .when(Boolean(d.notice), (el) => el.child(div().p(8).rounded(8).bg(tint(t.blocked, "22")).text_color(t.blocked).text_size(12).child(d.notice ?? "")))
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
