"use strict";

// Clubs: weekly meetings, one-off events, and how many you make it to.

import {
  $, el, api, nf, plural, emptyState, pill, reveal, makeTiles, loadMany, finishRender, wireRefresh,
  wireAddPanel, wireForm, act, initPage, renderHeader, cardError, opt,
} from "./common.js";

const CLUB_COLORS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)", "var(--c7)", "var(--c8)"];
const DAY_NAMES = { MON: "Mon", TUE: "Tue", WED: "Wed", THU: "Thu", FRI: "Fri", SAT: "Sat", SUN: "Sun" };
const reload = () => loadAll();
let colorOf = {};

function time12(hhmm) {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function renderMeetings(meetings) {
  const box = $("meetings");
  if (!meetings.length) return emptyState(box, "Nothing in the next two weeks.");
  const rows = meetings.map((m) => {
    const d = new Date(m.starts_at);
    const actions = el("span", { class: "row-actions" });
    if (m.status === "upcoming" || m.status === "attended") {
      const skip = el("button", { class: "ghost small", type: "button", text: "Skip" });
      skip.addEventListener("click", () => act(() => api(`/clubs/${m.club_id}/skip`, { method: "POST", body: JSON.stringify({ date: m.date }) }), reload));
      const cancel = el("button", { class: "ghost small", type: "button", text: "Cancelled" });
      cancel.addEventListener("click", () => act(() => api(`/clubs/${m.club_id}/cancel`, { method: "POST", body: JSON.stringify({ date: m.date }) }), reload));
      actions.append(skip, cancel);
    } else {
      const undo = el("button", { class: "ghost small", type: "button", text: "Undo" });
      undo.addEventListener("click", () => act(() => api(`/clubs/${m.club_id}/marks/${m.date}`, { method: "DELETE" }), reload));
      actions.append(undo);
    }
    return el("li", { class: `meeting-row${m.title ? " event" : ""}` },
      el("span", { class: "m-date" },
        el("b", { text: d.toLocaleDateString(undefined, { weekday: "short" }) }),
        el("small", { text: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) })),
      el("span", { class: "m-main" },
        el("span", { class: "course-tag" }, el("span", { class: "dot", style: { background: colorOf[m.club_id] } }), m.club),
        el("b", { text: m.title || "Meeting" }),
        el("small", { text: `${time12(m.start_time)} – ${time12(m.end_time)}` })),
      pill(m.status), actions);
  });
  box.replaceChildren(...rows);
  return () => gsap.from(rows, { opacity: 0, x: -16, duration: 0.45, stagger: 0.05, ease: "power2.out" });
}

function clubCard(c, next) {
  const color = colorOf[c.id];
  const rate = c.attendance_rate;
  const fill = el("div", { style: { width: `${rate == null ? 0 : rate * 100}%`, background: color } });
  const schedule = c.days.length ? `${c.days.map((d) => DAY_NAMES[d]).join(" & ")} · ${time12(c.start_time)}–${time12(c.end_time)}` : "Events only";
  const addEvent = el("button", { class: "ghost small", type: "button", text: "+ Event" });
  addEvent.addEventListener("click", () => {
    const panel = $("add-panel");
    if (panel.hidden) $("add-toggle").click();
    panel.querySelector('[data-tab="event"]').click();
    $("club-select").value = String(c.id);
    panel.querySelector('#form-event [name="title"]').focus();
  });
  const archive = el("button", { class: "ghost small", type: "button", text: c.active ? "Archive" : "Restore" });
  archive.addEventListener("click", () => act(() => api(`/clubs/${c.id}`, { method: "PATCH", body: JSON.stringify({ active: !c.active }) }), reload));
  const card = el("article", { class: `class-card${c.active ? "" : " archived"}`, style: { "--course": color } },
    el("div", { class: "cc-head" },
      el("div", {}, el("h3", { text: c.name }), el("p", { class: "muted", text: [c.role, schedule].filter(Boolean).join(" · ") })),
      el("div", { class: "cc-grade" }, el("span", { class: "grade-value", text: rate == null ? "–" : `${Math.round(rate * 100)}%` }),
        el("span", { class: "grade-letter", text: "attended" }))),
    el("div", { class: "mini-meter big" }, fill),
    el("p", { class: "cc-next" }, rate == null ? "No meetings yet"
      : `${c.attended} of ${plural(c.held, "meeting")}${c.skipped ? ` · ${plural(c.skipped, "skip")}` : ""}`),
    next ? el("p", { class: "cc-next muted", text: `Next: ${next.title || "Meeting"}, ${new Date(next.starts_at).toLocaleDateString(undefined, { weekday: "long" })} ${time12(next.start_time)}` }) : null,
    el("div", { class: "cc-foot" }, addEvent, archive));
  return { card, fill };
}

function renderClubCards(clubs, meetings) {
  const box = $("club-cards");
  if (!clubs.length) return emptyState(box, "No clubs yet. Use + Add.");
  const cards = clubs.map((c) => clubCard(c, meetings.find((m) => m.club_id === c.id && m.status === "upcoming")));
  box.replaceChildren(...cards.map((x) => x.card));
  cards.forEach((x, i) => reveal(x.card, () => gsap.from(x.fill, { width: 0, duration: 1.1, ease: "power3.out" }), (i % 3) * 0.08));
}

async function loadAll() {
  const res = await loadMany({ clubs: api("/clubs/all"), meetings: api("/clubs/upcoming?days=14") });
  if (!res) return;
  const { data, errors } = res;
  const clubs = data.clubs || [], meetings = data.meetings || [];
  colorOf = {};
  clubs.forEach((c, i) => { colorOf[c.id] = CLUB_COLORS[i % CLUB_COLORS.length]; });
  $("club-select").replaceChildren(...clubs.filter((c) => c.active).map((c) => el("option", { value: String(c.id), text: c.name })));

  const weekAhead = Date.now() + 7 * 86400000;
  const thisWeek = meetings.filter((m) => new Date(m.starts_at).getTime() <= weekAhead);
  const held = clubs.reduce((s, c) => s + c.held, 0), attended = clubs.reduce((s, c) => s + c.attended, 0);
  const events = meetings.filter((m) => m.title);
  renderHeader("Clubs", [plural(thisWeek.length, "meeting") + " this week", events[0] ? `next event: ${events[0].title}` : null].filter(Boolean).join(" · "));
  makeTiles($("tiles"), [
    { label: "This week", color: "var(--clubs)", value: thisWeek.length, format: (v) => plural(v, "meeting"), sub: "Meetings and events" },
    { label: "Clubs", color: "var(--clubs)", value: clubs.filter((c) => c.active).length, format: (v) => nf.format(Math.round(v)),
      sub: clubs.filter((c) => c.role && c.role !== "member").map((c) => `${c.role} of ${c.name}`)[0] || "Active" },
    { label: "Attendance", color: "var(--clubs)", value: held ? (100 * attended) / held : null, format: (v) => `${Math.round(v)}%`,
      sub: held ? `${attended} of ${plural(held, "meeting")}` : "No meetings yet", meter: held ? attended / held : null },
    { label: "Events coming up", color: "var(--clubs)", value: events.length, format: (v) => nf.format(Math.round(v)),
      sub: events[0] ? `${events[0].title}, ${new Date(events[0].starts_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "None in 2 weeks" },
  ]);
  if (data.meetings) reveal($("meetings").closest(".card"), renderMeetings(meetings)); else cardError("meetings", errors.meetings);
  if (data.clubs) renderClubCards(clubs, meetings); else cardError("club-cards", errors.clubs);
  finishRender();
}

function setup() {
  wireAddPanel((panel) => {
    const d = panel.querySelector('#form-event [name="date"]');
    if (!d.value) d.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  });
  wireForm($("form-club"), "/clubs", (f) => ({
    name: f.get("name"), role: opt(f.get("role")), days: f.getAll("days"),
    start_time: opt(f.get("start_time")), end_time: opt(f.get("end_time")),
  }), reload);
  wireForm($("form-event"), (form) => `/clubs/${form.querySelector('[name="club_id"]').value}/events`, (f) => ({
    title: f.get("title"), date: f.get("date"), start_time: f.get("start_time"), end_time: f.get("end_time"),
  }), reload);
  wireRefresh(loadAll);
  initPage(loadAll);
}

setup();
