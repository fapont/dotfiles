// Small building blocks shared by the hub views, styled from theme().
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, settings } from "herdr";
import { prState } from "./logic.js";
import { open } from "./data.js";

export const GLYPH = { blocked: "●", working: "◐", done: "✓", idle: "○" };
export const CI = { SUCCESS: ["✓ checks", "done"], FAILURE: ["✗ checks", "blocked"], ERROR: ["✗ checks", "blocked"], PENDING: ["… checks", "working"], EXPECTED: ["… checks", "working"] };
export const REVIEW = { APPROVED: ["approved", "done"], CHANGES_REQUESTED: ["changes", "blocked"], REVIEW_REQUIRED: ["in review", "muted"] };

// A color with alpha ("#rrggbb" + "33"), for tinted backgrounds.
export const tint = (color, alpha = "26") => (/^#[0-9a-f]{6}$/i.test(color) ? color + alpha : color);
export const mono = (el) => el.font_family(settings().font_family ?? "JetBrains Mono");

export function chip(text, color = "muted", filled = false) {
  const t = theme();
  const c = t[color] ?? color;
  return div().flex_none().px(6).py(1).rounded(5).text_size(11).text_color(c)
    .when(filled, (el) => el.bg(tint(c)))
    .when(!filled, (el) => el.border_1().border_color(t.border))
    .child(text);
}

export function button(id, label, onClick, { primary = false, danger = false, key } = {}) {
  const t = theme();
  const bg = danger ? t.blocked : primary ? t.solid : t.raised;
  const fg = danger || primary ? t.solid_foreground : t.foreground;
  return h_flex().id(id).flex_none().gap(6).items_center().h(24).px(8).rounded(6).text_size(12).cursor_pointer()
    .bg(bg).text_color(fg).border_1().border_color(danger || primary ? bg : t.border)
    .hover((s) => s.opacity(0.85))
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(label)
    .when(Boolean(key), (el) => el.child(div().px(4).rounded(3).text_size(10).bg(t.hover).text_color(t.muted).child(key)));
}

export function heading(label, n, extra) {
  const t = theme();
  return h_flex().pt(14).pb(6).gap(8).items_center().text_size(11).font_semibold().text_color(t.muted)
    .child(label.toUpperCase())
    .when(n !== undefined, (el) => el.child(div().px(6).rounded(8).bg(t.raised).text_color(t.foreground).child(String(n))))
    .when(Boolean(extra), (el) => el.child(div().text_color(t.dim).child(extra)));
}

export const link = (id, text, url, color) =>
  div().id(id).flex_none().cursor_pointer().text_color(color ?? theme().accent).hover((s) => s.opacity(0.75))
    .on_click((_e, cx) => { cx.stop_propagation(); open(url); }).child(text);

// "+214 -38" in the diff colors.
export const lines = (add, del) => {
  const t = theme();
  return h_flex().flex_none().gap(4).text_size(11)
    .child(div().text_color(t.ansi2).child(`+${add ?? 0}`))
    .child(div().text_color(t.ansi1).child(`-${del ?? 0}`));
};

export function prChips(pr, id) {
  const [label, color] = prState(pr);
  return h_flex().flex_wrap().gap(6).items_center()
    .child(link(`${id}-${pr.url}`, `${pr.repo}#${pr.number}`, pr.url))
    .child(chip(label, color, true))
    .child(lines(pr.add, pr.del));
}

export function card(id, body, accent) {
  const t = theme();
  return v_flex().id(id).gap(8).p(12).rounded(10).bg(accent ? tint(t[accent], "14") : t.surface)
    .border_1().border_color(accent ? tint(t[accent], "88") : t.border).child(body);
}
