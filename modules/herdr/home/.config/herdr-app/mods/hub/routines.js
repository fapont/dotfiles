// The Routines page, after Cockpit's: tiles for the week (running, runs per day, what needs a look, what runs
// next), a filter, the run inbox (finished runs not read yet), every routine unfolded onto its runs, and beside
// them the selected run's output or the selected routine's settings. A run's whole output opens in a reader in
// place of the lists (Markdown or plain), or in `less` in a tab. Methods mixed into the Hub view.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextView } from "gpui-base";
import { theme, run, shared, notify, readTextFile } from "herdr";
import { ago, parseWhen, nextRun, looksMarkdown, shq } from "./logic.js";
import { data, sh, show, ROUTINES, runsOf, runRoutine, runLog, setRunLog, setPaused } from "./data.js";
import { button, chip, tint, mono } from "./ui.js";

const STATE = {
  running: ["Running", "◐", "working"], paused: ["Paused", "⏸", "dim"], broken: ["Broken", "⚠", "blocked"],
  failed: ["Failed", "✗", "blocked"], ok: ["Ok", "✓", "ansi2"], never: ["Never ran", "○", "dim"],
};
const DAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const took = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const inMs = (ms) => (ms < 60_000 ? "<1 min" : ago(ms).replace(/m$/, " min").replace(/h$/, " h").replace(/d$/, " d"));

export function whenText(r) {
  const w = parseWhen(r.when);
  if (!w) return `when? "${r.when}"`;
  if (w.manual) return "by hand";
  if (w.on) return `on ${w.on}${r.repo ? ` · ${[r.repo].flat().join(", ")}` : ""}`;
  if (w.every) return `every ${w.every >= 3_600_000 ? `${w.every / 3_600_000} h` : `${w.every / 60_000} min`}`;
  return r.when;
}

export const routinesView = {
  initRoutines() {
    this.rtFilter = InputState.new({ placeholder: "Filter routines and runs…" });
    this.rtFilter.on("change", (_e, cx) => cx.notify());
    this.unfold = {};
  },

  renderRoutines() {
    const t = theme();
    const now = Date.now();
    const routines = data()?.routines ?? [];
    const log = runLog();
    const last = shared("hub.routineLast") ?? {};
    const q = (this.rtFilter?.value() ?? "").toLowerCase();
    const match = (...s) => !q || s.join(" ").toLowerCase().includes(q);

    const live = (name) => runsOf(name).filter((x) => x.state !== "finished");
    const runsFor = (name) => log.filter((e) => e.name === name);
    const nextOf = (r) => (r.paused ? null : nextRun(r.when, last[r.name] ?? now));
    const stateOf = (r) => {
      if (parseWhen(r.when) === null) return "broken";
      if (live(r.name).length) return "running";
      if (r.paused) return "paused";
      const e = runsFor(r.name)[0];
      return !e ? "never" : e.code === 0 ? "ok" : "failed";
    };
    const glyph = (state, size = 13) => div().w(16).flex_none().text_size(size).text_color(t[STATE[state][2]]).child(STATE[state][1]);
    const runState = (e) => (e.code === 0 ? "ok" : "failed");

    // Selection: a run of the log, or a routine. Default: the newest unread run, else the first routine.
    const inbox = log.filter((e) => !e.read && match(e.name, e.summary, e.why));
    let sel = this.rtSel;
    if (sel?.run && !log.some((e) => e.id === sel.run)) sel = null;
    if (sel?.routine && !routines.some((r) => r.name === sel.routine)) sel = null;
    sel ??= inbox[0] ? { run: inbox[0].id } : routines[0] ? { routine: routines[0].name } : null;
    const select = (s) => (_e, cx) => { this.rtSel = s; cx.notify(); };
    const isSel = (s) => (s.run && sel?.run === s.run) || (s.routine && sel?.routine === s.routine);
    const markRead = (ids, read = true) => setRunLog((l) => l.map((e) => (ids.includes(e.id) ? { ...e, read } : e)));

    // ---- tiles ----
    const weekAgo = new Date(new Date().setHours(0, 0, 0, 0) - 6 * 864e5).getTime();
    const week = log.filter((e) => e.started >= weekAgo);
    const running = routines.reduce((n, r) => n + live(r.name).length, 0);
    const failedWeek = week.filter((e) => e.code !== 0);
    const soonest = routines.filter(nextOf).sort((a, b) => nextOf(a) - nextOf(b))[0];
    const tile = (id, icon, label, body, right) => v_flex().id(id).flex_1().min_w(0).gap(6).p(16).rounded(10).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center().text_size(11).font_semibold().text_color(t.muted)
        .child(div().child(icon)).child(div().flex_1().child(label)).when(Boolean(right), (el) => el.child(div().font_normal().text_color(t.dim).child(right))))
      .child(body);
    const big = (value, sub, color) => v_flex().gap(4)
      .child(div().text_size(28).font_semibold().text_color(color ?? t.foreground).truncate().child(value))
      .child(div().text_size(12).text_color(t.dim).truncate().child(sub));
    const days = Array.from({ length: 7 }, (_, i) => {
      const from = weekAgo + i * 864e5;
      const runs = week.filter((e) => e.started >= from && e.started < from + 864e5);
      return { day: DAY[new Date(from).getDay()], ok: runs.filter((e) => e.code === 0).length, bad: runs.filter((e) => e.code !== 0).length, today: i === 6 };
    });
    const peak = Math.max(1, ...days.map((d) => d.ok + d.bad));
    const chart = h_flex().gap(6).items_end().pt(6).children(days.map((d) => v_flex().flex_1().items_center().gap(4)
      .child(v_flex().w_full().h(44).justify_end()
        .when(d.bad > 0, (el) => el.child(div().w_full().h(Math.max(3, (44 * d.bad) / peak)).bg(t.blocked).rounded_t(2)))
        .when(d.ok > 0, (el) => el.child(div().w_full().h(Math.max(3, (44 * d.ok) / peak)).bg(t.ansi2)))
        .when(!d.ok && !d.bad, (el) => el.child(div().w_full().h(2).bg(t.border))))
      .child(div().text_size(11).text_color(d.today ? t.foreground : t.dim).when(d.today, (e) => e.font_semibold()).child(d.day))));
    const tiles = v_flex().gap(12)
      .child(h_flex().gap(12)
        .child(tile("rt-running", "▷", "RUNNING", big(String(running), `${routines.filter((r) => !r.paused).length} of ${routines.length} active`, running ? t.working : null)))
        .child(tile("rt-week", "▥", "THIS WEEK", chart, `${week.length} run${week.length === 1 ? "" : "s"}`)))
      .child(h_flex().gap(12)
        .child(tile("rt-look", "⚠", "NEEDS A LOOK", big(String(inbox.filter((e) => e.code !== 0).length), `${failedWeek.length} failed this week`, inbox.some((e) => e.code !== 0) ? t.blocked : null)))
        .child(tile("rt-next", "◷", "NEXT", soonest ? big(soonest.name, `in ${inMs(nextOf(soonest) - now)} · ${whenText(soonest)}`) : big("—", "nothing scheduled"))));

    // ---- inbox and routines ----
    const section = (label, n, right) => h_flex().gap(8).items_center().pt(10).pb(2)
      .child(div().w(8).h(8).rounded(4).bg(t.dim))
      .child(div().text_size(11.5).font_semibold().text_color(t.muted).child(label))
      .child(div().px(7).rounded(8).bg(t.raised).text_size(11).child(String(n)))
      .child(div().flex_1().h(1).bg(t.border))
      .when(Boolean(right), (el) => el.child(right));
    const row = (id, s) => h_flex().id(id).gap(10).items_center().px(12).py(8).rounded(8).cursor_pointer()
      .bg(isSel(s) ? t.selected : t.background).hover((st) => st.bg(isSel(s) ? t.selected : t.hover)).on_click(select(s));
    const inboxRow = (e) => {
      const [word, , color] = STATE[runState(e)];
      return row(`in-${e.id}`, { run: e.id })
        .child(div().w(6).h(6).rounded(3).bg(t.accent))
        .child(glyph(runState(e)))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(8).items_center().child(div().text_size(13.5).font_semibold().child(e.name)).child(div().text_size(12).text_color(t[color]).child(word.toLowerCase())))
          .child(div().truncate().text_size(12).text_color(t.dim).child(e.summary || "(no output)")))
        .child(div().text_size(12).text_color(t.dim).child(`${ago(now - e.ended)} ago`.replace("now ago", "now")))
        .child(div().id(`read-${e.id}`).px(6).cursor_pointer().text_color(t.dim).hover((st) => st.text_color(t.foreground))
          .tooltip("Mark read").on_click((_e, cx) => { cx.stop_propagation(); markRead([e.id]); }).child("✉"));
    };
    const strip = (name) => h_flex().gap(2).items_end().children(runsFor(name).slice(0, 8).reverse()
      .map((e) => div().w(5).h(14).rounded(1).bg(e.code === 0 ? tint(t.ansi2, "aa") : t.blocked)));
    const routineRow = (r) => {
      const state = stateOf(r);
      const unread = runsFor(r.name).filter((e) => !e.read).length;
      const next = nextOf(r);
      const open = this.unfold[r.name];
      const runs = runsFor(r.name).slice(0, 10);
      return v_flex()
        .child(row(`ro-${r.name}`, { routine: r.name })
          .child(div().id(`fold-${r.name}`).w(12).text_color(t.dim).cursor_pointer()
            .on_click((_e, cx) => { cx.stop_propagation(); this.unfold[r.name] = !open; cx.notify(); }).child(open ? "▾" : "▸"))
          .child(glyph(state))
          .child(v_flex().flex_1().min_w(0)
            .child(h_flex().gap(8).items_center()
              .child(div().text_size(13.5).font_semibold().child(r.name))
              .child(div().text_size(12).text_color(state === "broken" ? t.blocked : t.dim).truncate().child(whenText(r)))
              .when(unread > 0, (el) => el.child(chip(`${unread} new`, "accent", true))))
            .child(div().truncate().text_size(12).text_color(t.dim).child(runsFor(r.name)[0]?.summary ?? (r.cwd ? `in ${r.cwd}` : ""))))
          .child(mono(div().px(8).py(2).rounded(6).bg(t.raised).text_size(11.5).text_color(t.muted)).child(String(r.run).trim().split(/\s+/)[0]))
          .child(strip(r.name))
          .child(div().w(80).text_size(12).text_color(t.dim).child(state === "running" ? "running" : next ? `in ${inMs(next - now)}` : r.paused ? "paused" : "")))
        .when(open, (el) => el.child(v_flex().pl(36).gap(2)
          .children(live(r.name).map((x) => h_flex().id(`lv-${x.address}`).gap(10).items_center().px(10).py(5).rounded(6).cursor_pointer()
            .hover((st) => st.bg(t.hover)).tooltip("Watch it live")
            .on_click(() => { show(null); run("terminal.peek", { terminal: x.address }); })
            .child(glyph("running", 12)).child(div().flex_1().text_size(12).child(`running for ${ago(now - x.created_ms)}`))))
          .children(runs.map((e) => h_flex().id(`ru-${e.id}`).gap(10).items_center().px(10).py(5).rounded(6).cursor_pointer()
            .bg(isSel({ run: e.id }) ? t.selected : t.background).hover((st) => st.bg(t.hover)).on_click(select({ run: e.id }))
            .child(glyph(runState(e), 12))
            .child(div().w(110).text_size(12).text_color(t.muted).child(`${new Date(e.started).toLocaleDateString([], { weekday: "short" })} ${hhmm(e.started)}`))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(e.summary || "(no output)"))
            .child(div().text_size(11.5).text_color(t.dim).child(took(e.ended - e.started)))))
          .when(!runs.length && !live(r.name).length, (e) => e.child(div().px(10).py(5).text_size(12).text_color(t.dim).child("No run yet.")))));
    };

    const yamlError = (data()?.errors ?? []).find((m) => m.includes("routines.yaml"));
    const left = v_flex().id("rt-left").flex_1().min_w(0).h_full().overflow_y_scrollbar().p(20).gap(12)
      .when(Boolean(yamlError), (el) => el.child(div().p(12).rounded(8).bg(tint(t.blocked, "1f")).border_1().border_color(tint(t.blocked, "88"))
        .text_size(12.5).text_color(t.blocked).child(`routines.yaml can't be read, no routine runs: ${yamlError}`)))
      .child(tiles)
      .child(Input.new(this.rtFilter).h(36).px(12).rounded(8).border_1().border_color(t.input).bg(t.surface).text_size(13))
      .child(section("INBOX", inbox.length, inbox.length ? button("rt-allread", "Mark all read", () => markRead(inbox.map((e) => e.id))) : null))
      .children(inbox.map(inboxRow))
      .when(!inbox.length, (el) => el.child(div().px(12).py(4).text_size(12).text_color(t.dim).child("Nothing new.")))
      .child(section("ROUTINES", routines.length))
      .children(routines.filter((r) => match(r.name, r.run, r.when)).map(routineRow))
      .when(!routines.length, (el) => el.child(div().px(12).py(4).text_size(12).text_color(t.dim).child(`No routine yet: add one in ${ROUTINES} (New routine).`)));

    return v_flex().size_full()
      .child(this.routinesHeader(routines, soonest && `next ${soonest.name} in ${inMs(nextOf(soonest) - now)}`))
      .child(h_flex().flex_1().min_h(0)
        .child(this.reader && log.some((e) => e.id === this.reader.id) ? this.readerView(log.find((e) => e.id === this.reader.id)) : left)
        .child(this.routinesSide(sel, { routines, log, now, nextOf, stateOf, live, markRead, glyph })));
  },

  // ---- the reader: a run's whole output, from its log file ----
  openReader(e, cx) {
    this.reader = { id: e.id, text: null, md: null };
    cx.notify();
    cx.spawn(async (cx) => {
      const text = (e.log && (await readTextFile(e.log).catch(() => null))) ?? e.output ?? "";
      if (this.reader?.id !== e.id) return;
      Object.assign(this.reader, { text: text.replace(/\s+$/, "") || "(no output)", md: looksMarkdown(text) });
      cx.notify();
    });
  },

  openLess(e) {
    if (!e.log) return notify({ title: "No log file", body: "This run ended before runs were saved to files: read it on the page." });
    show(null);
    run("terminal.open", { argv: ["zsh", "-lic", `less -R +G ${shq(e.log)}`], place: "tab" });
  },

  readerView(e) {
    const t = theme();
    const rd = this.reader;
    const ok = e.code === 0;
    // Plain text goes in a code fence: kept line by line, monospaced and selectable like the Markdown.
    const fence = "`".repeat(Math.max(3, ...[...(rd.text ?? "").matchAll(/`+/g)].map((m) => m[0].length + 1)));
    const body = rd.text === null ? div().text_color(t.dim).child("Loading…")
      : TextView.markdown(`rd-${e.id}-${rd.md ? "md" : "txt"}`, rd.md ? rd.text : `${fence}\n${rd.text}\n${fence}`).selectable(true);
    return v_flex().id("rt-reader").flex_1().min_w(0).h_full()
      .child(h_flex().gap(10).items_center().px(20).py(12).border_b_1().border_color(t.border)
        .child(button("rd-back", "← Back", (cx) => { this.reader = null; cx.notify(); }))
        .child(v_flex().flex_1().min_w(0)
          .child(h_flex().gap(8).items_center().child(div().text_size(14).font_semibold().child(e.name))
            .child(chip(ok ? "● Ok" : `● Failed · exit ${e.code}`, ok ? "ansi2" : "blocked", true)))
          .child(div().truncate().text_size(12).text_color(t.dim).child(`${new Date(e.started).toLocaleString()} · ${e.why || "—"}${e.log ? ` · ${e.log.replace(/^\/Users\/[^/]+/, "~")}` : ""}`)))
        .child(button("rd-kind", rd.md ? "Plain" : "Markdown", (cx) => { rd.md = !rd.md; cx.notify(); }))
        .child(button("rd-less", "Open in terminal", () => this.openLess(e))))
      .child(v_flex().id("rd-body").flex_1().min_h(0).overflow_y_scrollbar().px(24).py(16).text_size(13).child(body));
  },

  routinesHeader(routines, next) {
    const t = theme();
    return h_flex().gap(14).items_center().px(20).py(16).border_b_1().border_color(t.border)
      .child(div().w(40).h(40).rounded(10).flex_none().items_center().justify_center().flex().border_1().border_color(t.border).bg(t.surface).text_size(18).child("◷"))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(18).font_semibold().child("Routines"))
        .child(div().text_size(12.5).text_color(t.muted).child(`${routines.length} routine${routines.length === 1 ? "" : "s"}${next ? ` · ${next}` : ""} · runs while Herdr is open`)))
      .child(button("rt-refresh", "↻ Refresh", () => run("hub.refresh")))
      .child(button("rt-new", "+ New routine", () => this.editRoutines(), { primary: true }));
  },

  editRoutines() {
    show(null);
    run("terminal.open", { argv: ["zsh", "-lic", `\${EDITOR:-vi} ${ROUTINES}`], place: "tab" });
  },

  // Beside the lists: the selected run (status, why, output, actions) or routine (settings, next runs, actions).
  routinesSide(sel, { routines, log, now, nextOf, stateOf, live, markRead, glyph }) {
    const t = theme();
    const label = (text, right) => h_flex().items_center().pt(14).pb(6).child(div().flex_1().text_size(11).font_semibold().text_color(t.muted).child(text)).when(Boolean(right), (el) => el.child(right));
    const box = (text) => mono(v_flex().p(12).rounded(8).bg(t.raised).text_size(12.5)).children(String(text).split("\n").map((l) => div().child(l || " ")));
    const field = (k, v) => h_flex().gap(8).py(3).text_size(12.5).child(div().w(70).text_color(t.dim).child(k)).child(div().flex_1().min_w(0).child(v));
    const panel = v_flex().id("rt-side").w(400).flex_none().h_full().overflow_y_scrollbar().px(20).py(18).border_l_1().border_color(t.border);

    const e = sel?.run && log.find((x) => x.id === sel.run);
    if (e) {
      const r = routines.find((x) => x.name === e.name);
      const [word, , color] = STATE[e.code === 0 ? "ok" : "failed"];
      return panel
        .child(div().text_size(16).font_semibold().child(e.name))
        .child(div().text_size(12.5).text_color(t.dim).child(`run ${ago(now - e.ended)} ago`.replace("now ago", "just now")))
        .child(div().h(1).my(14).bg(t.border))
        .child(h_flex().gap(10).items_center()
          .child(chip(`● ${word}`, color, true))
          .child(div().text_size(12.5).text_color(t.muted).child(`${hhmm(e.started)} · ${took(e.ended - e.started)}${e.code ? ` · exit ${e.code}` : ""}`)))
        .child(div().pt(12).text_size(12.5).text_color(t.muted).child(`Why: ${e.why || "—"}`))
        .child(label("OUTPUT"))
        .child(box(e.output || "(no output)"))
        .child(label("ACTIONS"))
        .child(h_flex().gap(8).flex_wrap()
          .child(button("rs-readfull", "Read", (cx) => this.openReader(e, cx), { primary: true }))
          .child(button("rs-less", "Open in terminal", () => this.openLess(e)))
          .when(Boolean(r), (el) => el.child(button("rs-run", "▷ Run", () => runRoutine(r))))
          .child(button("rs-read", e.read ? "Mark unread" : "Mark read", () => markRead([e.id], !e.read)))
          .child(button("rs-routine", "Routine", (cx) => { this.rtSel = { routine: e.name }; cx.notify(); })));
    }

    const r = sel?.routine && routines.find((x) => x.name === sel.routine);
    if (!r) return panel.child(div().text_size(12.5).text_color(t.dim).child("Select a run or a routine."));
    const state = stateOf(r);
    const nexts = [];
    for (let at = nextOf(r); at && nexts.length < 3; at = nextRun(r.when, at)) nexts.push(at);
    const running = live(r.name)[0];
    return panel
      .child(h_flex().gap(8).items_center().child(glyph(state, 15)).child(div().text_size(16).font_semibold().child(r.name)))
      .child(div().text_size(12.5).text_color(t.dim).child(whenText(r)))
      .child(div().h(1).my(14).bg(t.border))
      .child(h_flex().gap(10).items_center().child(chip(STATE[state][0], STATE[state][2], true))
        .child(div().text_size(12.5).text_color(t.muted).child(`${log.filter((x) => x.name === r.name).length} runs logged`)))
      .child(label("SETTINGS"))
      .child(field("When", r.when ?? "manual"))
      .when(Boolean(r.repo), (el) => el.child(field("Repo", [r.repo].flat().join(", "))))
      .child(field("Folder", r.cwd ?? "~"))
      .child(field("Notify", r.notify ?? "always"))
      .child(label("RUNS"))
      .child(box(r.run))
      .when(nexts.length > 0, (el) => el.child(label("NEXT")).children(nexts.map((at) =>
        div().text_size(12.5).text_color(t.muted).py(2).child(`${new Date(at).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${hhmm(at)}`))))
      .child(label("ACTIONS"))
      .child(h_flex().gap(8).flex_wrap()
        .child(running
          ? button("rs-stop", "Stop", () => sh("hc", ["kill", running.address]), { danger: true })
          : button("rs-run", "▷ Run", () => runRoutine(r), { primary: true }))
        .when(Boolean(running), (el) => el.child(button("rs-watch", "Watch", () => { show(null); run("terminal.peek", { terminal: running.address }); })))
        .child(button("rs-pause", r.paused ? "Resume" : "Pause", () => setPaused(r.name, !r.paused)))
        .child(button("rs-edit", "Edit", () => this.editRoutines())));
  },
};
