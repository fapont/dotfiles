// Sidebar views: the rail (Tasks / Routines / Work), the spaces with their agents and what they ask me, the status strip.
// Methods mixed into the Hub view (this = the view copy).
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, Popup } from "gpui-base";
import { agents, terminals, spaces, focused, theme, shared, layout, run } from "herdr";
import { ago, pointerOn } from "./logic.js";
import { data, allAgents, needs, queue, ask, prsOf, changedAt, dismiss, say, press, show, focusAgent, SHOWN, runsOf } from "./data.js";
import { GLYPH, heading, lines, tint } from "./ui.js";

export const find = (node, id) => (node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean));
export const centerPage = () => (find(layout(), "center")?.active === "page" ? shared("hub.page") ?? "tasks" : null);

// The agent's own words for what it's on, without its status glyph.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}[(]+/u, "").trim();

// Counts the rail and the status strip share.
export function counts() {
  const d = data();
  const all = allAgents();
  const waiting = queue(d);
  return {
    // An agent's question counts by its decision's row, which stands for the agent's own.
    needs: needs().length + waiting.filter((x) => x.asker).length,
    queue: waiting.length,
    working: all.filter((a) => a.status === "working").length,
    idle: all.filter((a) => a.status === "idle").length,
    done: all.filter((a) => a.status === "done").length,
    tasks: (d?.tasks ?? []).filter((t) => SHOWN.includes(t.status)).length,
    // Routines whose last run failed.
    routinesFailed: (d?.routines ?? []).filter((r) => { const t = runsOf(r.name)[0]; return t?.state === "finished" && t.exit_code !== 0; }).length,
  };
}

const REPLY_SLOTS = 8;
const SIDEBAR_W = 330; // layouts/hub.json "sidebar"

export const side = {
  initReplies() {
    this.replyFor = [];
    this.replyPool = Array.from({ length: REPLY_SLOTS }, (_, i) => {
      const input = InputState.new({ placeholder: "Reply…" });
      input.on("submit", () => {
        const text = input.value().trim();
        if (!text || !this.replyFor[i]) return;
        say(this.replyFor[i], text);
        input.set_value("");
      });
      return input;
    });
  },

  renderRail() {
    const t = theme();
    const c = counts();
    const page = centerPage();
    const item = (id, glyph, label, badge, color) => {
      const on = page === id || (id === "work" && !page);
      return v_flex().id(`rail-${id}`).flex_1().items_center().gap(1).py(4).rounded(8).cursor_pointer()
        .bg(on ? t.selected : t.chrome).hover((s) => s.bg(t.hover))
        .on_click(() => show(id === "work" ? null : id))
        .child(h_flex().gap(3).items_center()
          .child(div().text_size(14).text_color(on ? t.foreground : t.muted).child(glyph))
          .when(badge > 0, (el) => el.child(div().px(5).rounded(8).text_size(10).bg(t[color]).text_color(t.solid_foreground).child(String(badge)))))
        .child(div().text_size(10).text_color(on ? t.foreground : t.dim).child(label));
    };
    return h_flex().id("hub-rail").size_full().px(10).gap(4).items_center().bg(t.chrome)
      .child(item("queue", "⚑", shared("hub.running") ? `Queue · ↻${shared("hub.running")}` : "Queue", c.queue, c.needs ? "blocked" : "done"))
      .child(item("tasks", "▦", "Tasks", c.tasks, "muted"))
      .child(item("routines", "↻", "Routines", c.routinesFailed, "blocked"))
      .child(item("work", "▣", "Work", 0, "blocked"));
  },

  // What a waiting agent asks, in a card over its row on hover: the question, its choices (Claude's own dialog
  // options, read off the screen), a reply box when the turn ended on a question, and dismiss.
  needBody(a) {
    const t = theme();
    const blocked = a.status === "blocked";
    const report = terminals().find((x) => x.address === a.address)?.report;
    const question = blocked ? report?.msg || "Needs your permission" : (ask(a.address) ?? "").replace(/^(❓|⛔) ?/u, "");
    const opts = shared("hub.opts")?.[a.address];
    const options = blocked && opts?.seq === a.seq ? opts.options : [];
    // Reply boxes come from a pool made in init (state can't be created while rendering).
    const slot = this.replySlot++;
    const input = !blocked && slot < this.replyPool.length ? this.replyPool[slot] : null;
    if (input) this.replyFor[slot] = a.address;
    return v_flex().id(`need-${a.address}`).w(320).gap(6).p(10).rounded(8).text_color(t.foreground)
      .bg(t.popover).border_1().border_color(tint(t.blocked, "88"))
      .on_hover((h, cx) => this.hoverNeed("card", a.address, h, cx))
      .child(h_flex().gap(6).items_start()
        .child(div().text_color(t.blocked).child(blocked ? "✋" : this.mark(a)))
        .child(div().flex_1().min_w(0).text_size(12).child(question))
        .child(div().id(`dismiss-${a.address}`).flex_none().text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); dismiss(a); }).child("✕")))
      .when(options.length > 0, (el) => el.child(v_flex().gap(4).children(options.map((o) =>
        h_flex().id(`opt-${a.address}-${o.n}`).gap(8).items_center().px(8).py(4).rounded(6).cursor_pointer()
          .bg(o.n === 1 ? tint(t.blocked, "22") : t.raised).border_1().border_color(o.n === 1 ? tint(t.blocked, "88") : t.border)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); press(a.address, o.keys); })
          .child(div().text_size(11).text_color(t.dim).child(String(o.n)))
          .child(div().text_size(12).truncate().child(o.label))))))
      .when(Boolean(input), (el) => el.child(Input.new(input).h(30).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12)));
  },

  mark(a) {
    return ask(a.address)?.startsWith("⛔") ? "⛔" : "?";
  },

  // The question card follows the hovered row at once, and closes shortly after the pointer leaves row and card.
  hoverNeed(part, address, hovered, cx) {
    this.needIn = pointerOn(this.needIn ?? {}, part, address, hovered);
    if (hovered) this.needOpen = address;
    if (!hovered) cx.timer.after(120, (cx) => {
      if (this.needIn.row || this.needIn.card) return;
      this.needOpen = null;
      cx.notify();
    });
    cx.notify();
  },

  // Every space (click to switch), its agents under it; hovering an agent that needs me shows its question.
  renderSpaces() {
    const t = theme();
    const d = data();
    const shown = focused()?.terminal;
    const all = agents();
    const waiting = new Set(needs().map((a) => a.address));
    this.replySlot = 0;
    // Answered or dismissed with the pointer on it: its card goes, and no hover-out comes.
    if (this.needOpen && !waiting.has(this.needOpen)) { this.needOpen = null; this.needIn = {}; }
    const agentRow = (a) => {
      const pr = prsOf(d?.tasks.find((x) => x.herdr === a.space), d)[0];
      const since = changedAt(a);
      const need = waiting.has(a.address);
      const color = need ? t.blocked : t[a.status] ?? t.dim;
      const row = h_flex().id(`agent-${a.address}`).gap(8).items_center().ml(12).px(8).py(4).rounded(8).cursor_pointer()
        .bg(a.address === shown ? t.selected : t.chrome).hover((s) => s.bg(t.hover))
        .on_click(() => focusAgent(a.address))
        .child(div().w(12).text_color(color).child(need ? (a.status === "blocked" ? "✋" : this.mark(a)) : GLYPH[a.status] ?? "○"))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.5).text_color(t.muted).child(clean(a.title) || a.tab_name))
          .when(Boolean(pr), (el) => el.child(h_flex().gap(6).text_size(11).text_color(t.dim)
            .child(`#${pr.number}`).when(pr.review === "APPROVED", (e) => e.child(div().text_color(t.done).child("approved"))).child(lines(pr.add, pr.del)))))
        .when(Boolean(since), (el) => el.child(div().text_size(11).text_color(need ? t.blocked : t.dim).child(ago(Date.now() - since))));
      if (!need) return row;
      // A Popup opens below or above its trigger: margins move the card to the row's right, top-aligned
      // with it, its left edge over the row's end so the pointer reaches it without a gap.
      // ponytail: offsets assume the 330px sidebar and these row heights; measure if either changes.
      return Popup.new(`pop-${a.address}`, row.on_hover((h, cx) => this.hoverNeed("row", a.address, h, cx))).anchor("top_left")
        .when(this.needOpen === a.address, (el) => el.content(div().ml(SIDEBAR_W - 22 - 30).mt(pr ? -42 : -26).child(this.needBody(a))));
    };
    return v_flex().id("hub-spaces").size_full().overflow_y_scrollbar().px(10).pb(10).bg(t.chrome).text_color(t.foreground)
      .child(heading("Spaces", spaces().length, waiting.size ? `${waiting.size} need${waiting.size > 1 ? "" : "s"} you` : null))
      .children(spaces().map((s) => {
        const list = all.filter((a) => a.space === s.id);
        const n = list.filter((a) => waiting.has(a.address)).length;
        return v_flex().pt(2)
          .child(h_flex().id(`space-${s.id}`).gap(8).items_center().px(8).py(5).rounded(8).cursor_pointer()
            .bg(s.active ? t.selected : t.chrome).hover((st) => st.bg(t.hover))
            .on_click(() => { show(null); run("space.select", { id: s.id }); })
            .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(s.active ? t.foreground : t.muted).child(s.name))
            .when(n > 0, (el) => el.child(div().flex_none().px(6).rounded(8).text_size(10).bg(t.blocked).text_color(t.solid_foreground).child(String(n)))))
          .children(list.map(agentRow));
      }));
  },

  renderStatus() {
    const t = theme();
    const c = counts();
    const item = (glyph, n, label, color) => h_flex().gap(5).items_center().text_color(n ? t[color] : t.dim).child(glyph).child(`${n} ${label}`);
    return h_flex().id("hub-status").size_full().px(14).gap(16).items_center().text_size(12).bg(t.chrome)
      .child(item("●", c.needs, "need you", "blocked"))
      .child(item("◐", c.working, "working", "working"))
      .child(item("✓", c.done, "done", "done"))
      .child(item("○", c.idle, "idle", "idle"));
  },
};
