// The right panel's review: the shown agent's changes (local, branch, or PR), commented line by
// line, then sent back to that agent as one message. Methods mixed into the Hub view.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { agents, focused, panes, theme, notify } from "herdr";
import { parseDiff, reviewMessage, prState } from "./logic.js";
import { sh, say, taskOfSpace, prsOf, worktreeOf } from "./data.js";
import { button, chip, mono, tint, lines } from "./ui.js";

const SCOPES = [["local", "Local"], ["branch", "Branch"], ["pr", "PR"]];
const MAX_LINES = 3000;

// The agent the panel reviews: the focused one, else the first in the shown space.
function target() {
  const f = focused();
  const all = agents();
  return all.find((a) => a.address === f?.terminal) ?? all.find((a) => a.space === f?.space) ?? null;
}
const cwdOf = (a) => panes().find((p) => p.terminal === a?.address)?.cwd ?? focused()?.cwd ?? null;

export const review = {
  initReview(cx) {
    this.scope = "local";
    this.comments = [];
    this.files = [];
    this.folded = {};
    this.note = InputState.new({ placeholder: "Leave a comment… (Enter adds, Esc cancels)" });
    this.note.on("submit", () => this.addComment());
    this.loadDiff(cx);
    cx.timer.every(15_000, (cx) => this.loadDiff(cx, true));
  },

  loadDiff(cx, quiet) {
    const a = target();
    const cwd = cwdOf(a);
    const key = `${cwd}|${this.scope}|${this.prUrl ?? ""}`;
    if (quiet && key !== this.key) return; // the timer only refreshes what is shown
    this.key = key;
    this.agent = a;
    if (!cwd) { this.files = []; this.error = "No agent here."; cx.notify(); return; }
    const task = taskOfSpace(a?.space);
    const prs = prsOf(task);
    cx.spawn(async (cx) => {
      let r;
      const tree = await worktreeOf(cwd, [task?.branch, ...prs.map((pr) => pr.branch)]);
      if (this.key !== key) return;
      this.tree = tree;
      if (this.scope === "pr" && prs.length) {
        r = await sh("gh", ["pr", "diff", (prs.find((pr) => pr.url === this.prUrl) ?? prs[0]).url, "--color=never"]);
      } else if (!tree) {
        r = { code: 1, stderr: `No worktree here${task?.branch ? ` for ${task.branch}` : ""}: ${cwd} is not one.` };
      } else if (this.scope === "pr") {
        r = await sh("gh", ["pr", "diff", "--color=never"], { cwd: tree });
      } else {
        let from = "HEAD";
        if (this.scope === "branch") {
          const def = await sh("git", ["rev-parse", "--abbrev-ref", "origin/HEAD"], { cwd: tree });
          const base = await sh("git", ["merge-base", "HEAD", def.code ? "origin/main" : def.stdout.trim()], { cwd: tree });
          from = base.stdout.trim() || "origin/main";
        }
        r = await sh("git", ["--no-optional-locks", "diff", from, "--no-color", "--no-ext-diff"], { cwd: tree });
      }
      if (this.key !== key) return;
      this.error = r.code ? r.stderr.trim().split("\n")[0] || `exit ${r.code}` : null;
      this.files = r.code ? [] : parseDiff(r.stdout);
      this.cwd = cwd;
      // Nothing uncommitted: show the branch instead, unless I picked Local myself.
      if (this.scope === "local" && !this.files.length && !this.picked && !r.code) { this.scope = "branch"; this.key = null; this.loadDiff(cx); return; }
      cx.notify();
    });
  },

  addComment() {
    const text = this.note.value().trim();
    if (text && this.editing) this.comments.push({ ...this.editing, text });
    this.editing = null;
    this.note.set_value("");
    this.notifyView?.();
  },

  submitReview(cx) {
    const a = this.agent;
    if (!a || !this.comments.length) return;
    say(a.address, reviewMessage(SCOPES.find(([s]) => s === this.scope)[1].toLowerCase(), this.comments), { task: taskOfSpace(a.space)?.id, why: "review" });
    notify({ title: "Review sent", body: `${this.comments.length} comment(s) to ${a.space_name}`, level: "success" });
    this.comments = [];
    cx.notify();
  },

  renderReview(cx) {
    const t = theme();
    const a = target();
    if (cwdOf(a) !== this.cwd && this.key) { this.picked = false; this.scope = "local"; }
    const prs = prsOf(taskOfSpace(a?.space));
    if (this.prUrl && !prs.some((pr) => pr.url === this.prUrl)) this.prUrl = null;
    if (`${cwdOf(a)}|${this.scope}|${this.prUrl ?? ""}` !== this.key) this.loadDiff(cx);
    const prPick = this.prUrl ?? prs[0]?.url;
    this.notifyView = () => cx.notify();
    const add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    let budget = MAX_LINES;
    const lineRow = (f, l, i) => {
      const no = l.new ?? l.old;
      const bg = l.kind === "add" ? tint(t.ansi2, "1f") : l.kind === "del" ? tint(t.ansi1, "1f") : t.background;
      const here = this.editing?.path === f.path && this.editing?.idx === i;
      const notes = this.comments.filter((c) => c.path === f.path && c.idx === i);
      return v_flex()
        .child(h_flex().id(`dl-${f.path}-${i}`).bg(here ? tint(t.accent, "33") : bg).cursor_pointer().hover((s) => s.bg(tint(t.accent, "22")))
          .on_click((_e, cx) => {
            if (l.kind === "hunk") return;
            this.editing = { path: f.path, idx: i, line: no, code: l.text };
            this.note.focus();
            cx.notify();
          })
          .child(div().w(40).flex_none().pr(6).text_size(11).text_color(t.dim).child(l.kind === "hunk" ? "" : String(no)))
          .child(div().w(12).flex_none().text_color(l.kind === "add" ? t.ansi2 : l.kind === "del" ? t.ansi1 : t.dim).child(l.kind === "add" ? "+" : l.kind === "del" ? "-" : ""))
          .child(mono(div().flex_1().min_w(0).truncate().text_size(12).text_color(l.kind === "hunk" ? t.accent : t.foreground).child(l.text || " "))))
        .children(notes.map((c) => h_flex().gap(8).mx(8).my(4).p(8).rounded(6).bg(t.surface).border_1().border_color(t.border).text_size(12)
          .child(div().flex_1().child(`💬 ${c.text}`))
          .child(div().id(`rm-${f.path}-${i}-${this.comments.indexOf(c)}`).cursor_pointer().text_color(t.dim).child("✕")
            .on_click((_e, cx) => { this.comments.splice(this.comments.indexOf(c), 1); cx.notify(); }))))
        .when(here, (el) => el.child(v_flex().gap(6).m(8).p(10).rounded(8).bg(t.popover).border_1().border_color(t.accent)
          .child(h_flex().gap(6).text_size(12).child(`💬 ${f.path.split("/").pop()}:${no}`))
          .child(mono(div().px(6).py(3).rounded(4).bg(t.surface).text_size(11.5).truncate().child(l.text || " ")))
          .child(Input.new(this.note).h(30).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12))
          .child(h_flex().gap(6).justify_end()
            .child(button("note-cancel", "Cancel", (cx) => { this.editing = null; cx.notify(); }))
            .child(button("note-add", "Add comment", () => this.addComment(), { primary: true })))));
    };
    return v_flex().id("hub-review").size_full().bg(t.chrome).text_color(t.foreground)
      .child(v_flex().p(12).gap(8)
        .child(h_flex().gap(8).items_center()
          .child(v_flex().flex_1().min_w(0)
            .child(div().font_semibold().truncate().child(a?.space_name ?? "No agent"))
            .child(div().text_size(11).text_color(t.dim).truncate().child(this.tree ?? this.cwd ?? "")))
          .child(div().text_size(12).text_color(t.muted).child(`${this.files.length} files`))
          .child(div().text_size(12).text_color(t.ansi2).child(`+${add}`))
          .child(div().text_size(12).text_color(t.ansi1).child(`-${del}`))
          .child(button("diff-refresh", "↻", (cx) => { this.key = null; this.loadDiff(cx); })))
        .child(h_flex().gap(2).p(2).rounded(8).bg(t.surface).children(SCOPES.map(([s, label]) =>
          div().id(`scope-${s}`).flex_1().py(3).rounded(6).text_size(12).cursor_pointer().text_color(this.scope === s ? t.foreground : t.muted)
            .bg(this.scope === s ? t.raised : t.surface)
            .on_click((_e, cx) => { this.scope = s; this.picked = true; this.key = null; this.loadDiff(cx); }).child(label))))
        // Which of the task's PRs the PR tab shows.
        .when(this.scope === "pr" && prs.length > 1, (el) => el.child(h_flex().flex_wrap().gap(4).children(prs.map((pr) =>
          h_flex().id(`pick-${pr.url}`).gap(6).items_center().px(8).py(3).rounded(6).cursor_pointer().text_size(11.5)
            .bg(pr.url === prPick ? t.selected : t.surface).border_1().border_color(pr.url === prPick ? t.accent : t.border)
            .hover((st) => st.bg(t.hover))
            .on_click((_e, cx) => { this.prUrl = pr.url; this.loadDiff(cx); })
            .child(div().text_color(t[prState(pr)[1]] ?? t.muted).child("●"))
            .child(`${pr.repo}#${pr.number}`)
            .child(lines(pr.add, pr.del)))))))
      .child(v_flex().id("diff-body").flex_1().min_h(0).overflow_y_scrollbar()
        .when(Boolean(this.error), (el) => el.child(div().p(12).text_size(12).text_color(t.blocked).child(this.error)))
        .when(!this.error && !this.files.length, (el) => el.child(div().p(12).text_size(12).text_color(t.dim).child("No changes.")))
        .children(this.files.map((f) => {
          const folded = this.folded[f.path];
          const shown = folded ? [] : f.lines.slice(0, Math.max(0, budget));
          budget -= shown.length;
          return v_flex()
            .child(h_flex().id(`df-${f.path}`).gap(8).px(10).py(6).bg(t.surface).cursor_pointer().border_b(1).border_color(t.border)
              .on_click((_e, cx) => { this.folded[f.path] = !folded; cx.notify(); })
              .child(div().text_color(t.dim).child(folded ? "▸" : "▾"))
              .child(mono(div().flex_1().truncate().text_size(12).child(f.path)))
              .child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)).child(div().text_size(11).text_color(t.ansi1).child(`-${f.del}`)))
            .children(shown.map((l, i) => lineRow(f, l, i)));
        }))
        .when(budget < 0, (el) => el.child(div().p(12).text_size(11).text_color(t.dim).child(`Diff cut at ${MAX_LINES} lines.`))))
      .child(h_flex().p(10).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().text_size(12).text_color(t.muted).child(this.comments.length ? `${this.comments.length} comment(s)` : "Click a line to comment"))
        .child(button("submit-review", "➤ Submit review", (cx) => this.submitReview(cx), { primary: this.comments.length > 0 })));
  },
};
