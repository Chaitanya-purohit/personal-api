"use strict";

// School dashboard: class-first view of homework, deadlines, how early you submit,
// grades, personal projects and clubs. Shared helpers live in common.js.

import {
  $, el, svg, svgText, api, Unauthorized, MOTION, state, nf, plural, shortDate,
  reveal, countUp, emptyState, columnChart, hbarChart, sparkline, tableView, cardError, pill, showLogin,
  showApp, initPage, renderHeader, showTip, hideTip, niceStep,
} from "./common.js";

// Each class gets a fixed identity color, in course order (categorical slots 1-8).
const COURSE_COLORS = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)", "var(--c7)", "var(--c8)"];
let courseColor = {};
let lastData = null;
let tickTimer = null;

// --- formatting ---------------------------------------------------------------------

function countdown(seconds) {
  const s = Math.abs(seconds);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const text = d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  return seconds < 0 ? `${text} overdue` : `in ${text}`;
}

function urgency(seconds, status) {
  if (status === "overdue" || seconds < 0) return { tone: "critical", icon: "✕" };
  if (seconds < 86400) return { tone: "critical", icon: "!" };
  if (seconds < 3 * 86400) return { tone: "warning", icon: "◷" };
  return { tone: "neutral", icon: "○" };
}

function dueText(iso) {
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

function fmtHours(h) {
  if (h == null) return "–";
  if (h < 0) return `${fmtHours(-h)} late`;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${Math.round(h)}h`;
  return `${(h / 24).toFixed(h < 240 ? 1 : 0)} days`;
}

function courseTag(code) {
  if (!code) return null;
  return el("span", { class: "course-tag" }, el("span", { class: "dot", style: { background: courseColor[code] || "var(--text-2)" } }), code);
}

async function act(fn) {
  try {
    await fn();
    await loadAll();
  } catch (e) {
    if (e instanceof Unauthorized) return showLogin(e.message);
    $("page-error").hidden = false;
    $("page-error").textContent = e.message;
  }
}

// --- tiles ------------------------------------------------------------------------------

function renderTiles({ overview, grades }) {
  const t = overview ? overview.totals : {};
  const graded = (grades || []).filter((g) => g.percent != null);
  const avg = graded.length ? graded.reduce((s, g) => s + g.percent, 0) / graded.length : null;
  const defs = [
    { label: "Due this week", value: t.due_this_week, format: (v) => nf.format(Math.round(v)), sub: "Assignments and exams" },
    { label: "Overdue", value: t.overdue, format: (v) => nf.format(Math.round(v)), sub: t.overdue ? "Hand these in or drop them" : "All caught up",
      tone: t.overdue ? "critical" : null },
    { label: "You usually submit", value: null, text: t.median_lead ? t.median_lead.replace(" early", "") : "–",
      sub: t.median_lead ? (t.median_lead.endsWith("late") ? "after the deadline" : "before the deadline") : "No submissions yet" },
    { label: "Average grade", value: avg, format: (v) => `${v.toFixed(1)}%`, sub: graded.length ? `Across ${plural(graded.length, "class", "classes")}` : "No grades yet" },
  ];
  const nodes = defs.map((d) => {
    const value = el("div", { class: "t-value", text: d.text || (d.value == null ? "–" : d.format(d.value)) });
    const node = el("div", { class: `tile${d.tone ? ` tone-${d.tone}` : ""}` },
      el("div", { class: "t-label" }, el("span", { class: "dot", style: { background: "var(--school)" } }), d.label),
      value, el("div", { class: "t-sub", text: d.sub }));
    return { node, value, d };
  });
  $("tiles").replaceChildren(...nodes.map((n) => n.node));
  nodes.forEach((n, i) => reveal(n.node, () => { if (n.d.value != null) countUp(n.value, n.d.value, n.d.format); }, i * 0.08));
}

// --- due list ---------------------------------------------------------------------------

function dueRow(a) {
  const u = urgency(a.seconds_left, a.status);
  const chip = el("span", { class: `countdown ${a.submitted_at ? "good" : u.tone}`, "data-due": a.due_at },
    el("span", { class: "icon", "aria-hidden": "true", text: a.submitted_at ? "✓" : u.icon }),
    el("span", { class: "cd-text", text: a.submitted_at ? a.lead : countdown(a.seconds_left) }));
  const actions = el("span", { class: "due-actions" });
  if (a.submittable && !a.submitted_at) {
    const btn = el("button", { class: "small", type: "button", text: "Mark submitted" });
    btn.addEventListener("click", () => {
      btn.disabled = true;
      if (MOTION) gsap.to(btn.closest("li"), { backgroundColor: "var(--good-wash)", duration: 0.25, yoyo: true, repeat: 1 });
      act(() => api(`/school/assignments/${a.id}/submit`, { method: "POST" }));
    });
    actions.append(btn);
  } else if (a.submitted_at) {
    const undo = el("button", { class: "ghost small", type: "button", text: "Undo" });
    undo.addEventListener("click", () => act(() => api(`/school/assignments/${a.id}/submit`, { method: "DELETE" })));
    actions.append(pill("submitted", "Submitted"), undo);
  } else {
    actions.append(pill(a.status === "done" ? "done" : "due", a.kind[0].toUpperCase() + a.kind.slice(1)));
  }
  return el("li", { class: a.status === "overdue" ? "overdue" : "" },
    chip,
    el("span", { class: "due-title" },
      el("b", { text: a.title }), " ", courseTag(a.course),
      el("small", { text: `${a.kind} · ${dueText(a.due_at)}` })),
    actions);
}

function renderDue(up) {
  const list = $("due");
  const items = [...up.overdue, ...up.upcoming];
  if (!items.length) return emptyState(list, "Nothing due in the next two weeks. Add assignments with + Add.");
  const rows = items.map(dueRow);
  list.replaceChildren(...rows);
  return () => gsap.from(rows, { opacity: 0, x: -20, duration: 0.5, ease: "power3.out", stagger: 0.05 });
}

/** Keep the countdown chips ticking without re-rendering. */
function tickCountdowns() {
  for (const chip of document.querySelectorAll(".countdown[data-due]")) {
    if (chip.classList.contains("good")) continue;
    const secs = Math.round((new Date(chip.dataset.due) - Date.now()) / 1000);
    chip.querySelector(".cd-text").textContent = countdown(secs);
  }
}

// --- class cards ---------------------------------------------------------------------------

function nextMeetingText(iso) {
  if (!iso) return "No more classes this term";
  const d = new Date(iso);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const today = new Date();
  const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `Tomorrow ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
}

function classCard(c, grade) {
  const color = courseColor[c.code];
  const g = c.grade;
  const gradeValue = el("span", { class: "grade-value", text: g.percent == null ? "–" : `${g.percent.toFixed(1)}%` });
  const att = c.attendance.attendance_rate;
  const attFill = el("div", { style: { width: `${att == null ? 0 : att * 100}%`, background: color } });
  const details = el("div", { class: "class-details", hidden: true });
  const toggle = el("button", { class: "ghost small", type: "button", "aria-expanded": "false", text: "Details" });
  toggle.addEventListener("click", async () => {
    const open = details.hidden;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Hide" : "Details";
    if (open) {
      details.hidden = false;
      details.replaceChildren(el("p", { class: "muted", text: "Loading…" }));
      try {
        renderClassDetails(details, c, await api(`/school/assignments?course=${encodeURIComponent(c.code)}`));
      } catch (e) {
        if (e instanceof Unauthorized) return showLogin(e.message);
        details.replaceChildren(el("p", { class: "card-error", text: e.message }));
      }
      if (MOTION) gsap.from(details, { height: 0, opacity: 0, duration: 0.45, ease: "power2.out", clearProps: "height,opacity" });
    } else {
      details.hidden = true;
    }
  });

  const card = el("article", { class: "class-card", style: { "--course": color } },
    el("div", { class: "cc-head" },
      el("div", {}, el("h3", { text: c.code }), el("p", { class: "muted", text: c.name })),
      el("div", { class: "cc-grade" }, gradeValue,
        el("span", { class: "grade-letter", text: g.letter || "" }))),
    el("p", { class: "cc-mode", text: g.percent == null ? "No grades yet"
      : g.mode === "weighted" ? `Weighted (${g.scale_source === "default" ? "default scale" : g.scale_source})`
        : "Plain points until you add the syllabus" }),
    el("dl", { class: "cc-stats" },
      el("div", {}, el("dt", { text: "Next class" }), el("dd", { text: nextMeetingText(c.next_meeting) })),
      el("div", {}, el("dt", { text: "Due this week" }), el("dd", { text: c.overdue ? `${c.due_this_week} · ${c.overdue} overdue` : String(c.due_this_week) })),
      el("div", {}, el("dt", { text: "Usually submits" }), el("dd", { text: c.habits.median_lead || "–" })),
      el("div", {}, el("dt", { text: "Attendance" }),
        el("dd", {}, att == null ? "–" : `${Math.round(att * 100)}%`, el("div", { class: "mini-meter" }, attFill)))),
    c.next_due
      ? el("p", { class: "cc-next" }, el("span", { class: "muted", text: "Next up: " }), el("b", { text: c.next_due.title }),
        ` · ${countdown(c.next_due.seconds_left)}`)
      : el("p", { class: "cc-next muted", text: "Nothing due right now" }),
    el("div", { class: "cc-foot" }, toggle),
    details);
  return { card, gradeValue, g, attFill };
}

function renderClassDetails(box, course, items) {
  const graded = [...items].sort((a, b) => a.due_at.localeCompare(b.due_at));
  const rows = graded.map((a) => {
    let score;
    if (a.percent != null) {
      score = el("span", { text: `${nf.format(a.points_earned)}/${nf.format(a.points_possible)} (${a.percent}%)` });
    } else if (a.seconds_left < 0) {
      const input = el("input", { type: "number", min: 0, step: "any", class: "score-input",
        "aria-label": `Score for ${a.title}`, placeholder: a.points_possible ? `/ ${nf.format(a.points_possible)}` : "score" });
      const save = el("button", { class: "ghost small", type: "button", text: "Save" });
      save.addEventListener("click", () => {
        if (input.value === "") return;
        const body = { points_earned: Number(input.value) };
        if (!a.points_possible) body.points_possible = 100;
        act(() => api(`/school/assignments/${a.id}`, { method: "PATCH", body: JSON.stringify(body) }));
      });
      score = el("span", { class: "score-edit" }, input, save);
    } else {
      score = el("span", { class: "muted", text: "Not yet" });
    }
    return el("tr", {},
      el("td", {}, el("b", { text: a.title }), el("small", { class: "muted", text: ` ${a.kind}${a.category ? ` · ${a.category}` : ""}` })),
      el("td", { text: shortDate(a.due_at.slice(0, 10)) }),
      el("td", {}, a.lead ? a.lead : pill(a.status)),
      el("td", {}, score));
  });
  const g = lastData.grades.find((x) => x.code === course.code);
  const cats = g && g.categories.length
    ? el("ul", { class: "cats" }, g.categories.map((c) => el("li", {},
      el("b", { text: c.name }), ` ${c.weight}%`, c.drop_lowest ? ` (drops lowest ${c.drop_lowest})` : "",
      el("span", { class: "muted", text: c.percent == null ? " · nothing graded" : ` · ${c.percent}%` }))))
    : el("p", { class: "muted", text: "No grading weights yet. When you upload the syllabus, its categories and letter scale go here (PUT /school/courses/" + course.code + "/grading)." });
  box.replaceChildren(...[
    el("h4", { text: "Grading" }), cats,
    g && g.uncategorized ? el("p", { class: "muted", text: `${plural(g.uncategorized, "graded item")} without a matching category (not counted).` }) : null,
    el("h4", { text: "Assignments" }),
    rows.length
      ? el("div", { class: "scroll-x" }, el("table", { class: "assign-table" },
        el("thead", {}, el("tr", {}, ["Item", "Due", "Handed in", "Score"].map((h) => el("th", { text: h })))),
        el("tbody", {}, rows)))
      : el("p", { class: "muted", text: "No assignments yet." }),
  ].filter(Boolean));
}

function renderClassCards(overview, grades) {
  const box = $("class-cards");
  if (!overview.courses.length) return emptyState(box, "No classes yet. Add them with POST /classes/courses on the /docs page.");
  const cards = overview.courses.map((c) => classCard(c, grades));
  box.replaceChildren(...cards.map((x) => x.card));
  cards.forEach((x, i) => reveal(x.card, () => {
    if (x.g.percent != null) countUp(x.gradeValue, x.g.percent, (v) => `${v.toFixed(1)}%`);
    gsap.from(x.attFill, { width: 0, duration: 1.1, ease: "power3.out" });
  }, (i % 2) * 0.08));
}

// --- habits -------------------------------------------------------------------------------

function renderHabits(h) {
  const o = h.overall;
  $("habits-sub").textContent = o.submitted
    ? `${plural(o.submitted, "submission")} · ${Math.round(o.on_time_rate * 100)}% on time · ${Math.round(o.last_minute_rate * 100)}% in the last hour`
    : "Time between handing in and the deadline";
  const a1 = columnChart($("chart-habits"), o.buckets.map((b) => ({ label: b.bucket === "Late" ? "After the deadline" : `${b.bucket} before`, short: b.bucket, value: b.count })), {
    color: "var(--school)", format: (v) => plural(v, "submission"), empty: "Mark assignments as submitted to see this.",
    title: "Submissions by how long before the deadline", headers: ["Before the deadline", "Submissions"], xEvery: 1,
  });
  const rows = h.courses.map((c) => ({ label: c.code, value: Math.max(0, c.median_lead_hours), raw: c.median_lead_hours }))
    .sort((a, b) => b.value - a.value);
  const a2 = hbarChart($("chart-habits-courses"), rows, {
    color: "var(--school)", format: (v) => fmtHours(v), empty: "No submissions yet.",
  });
  // Color each class's bar with its identity color (identity is also in the label).
  document.querySelectorAll("#chart-habits-courses .hbar").forEach((row, i) => {
    row.querySelector(".fill").style.background = courseColor[rows[i].label] || "var(--school)";
    if (rows[i].raw < 0) row.querySelector(".num").textContent = fmtHours(rows[i].raw);
  });
  reveal($("chart-habits").closest(".card"), a1);
  reveal($("chart-habits-courses").closest(".card"), a2, 0.1);
}

// --- grade trend (multi-line, step after each graded item) ------------------------------------

function gradeTrend(container, series) {
  container.replaceChildren();
  const legend = $("grades-legend");
  legend.replaceChildren();
  if (!series.length) return emptyState(container, "Enter scores for graded work to see your grades move over the term.");

  const W = Math.max(300, container.clientWidth || 700);
  const H = 240;
  const m = { top: 16, right: 64, bottom: 24, left: 40 };
  const plotW = W - m.left - m.right;
  const plotH = H - m.top - m.bottom;
  const all = series.flatMap((s) => s.points.map((p) => p.percent));
  const lo = Math.max(0, Math.min(90, Math.floor((Math.min(...all) - 5) / 10) * 10));
  const hi = 100;
  const y = (v) => m.top + plotH - ((v - lo) / (hi - lo)) * plotH;
  const t0 = Math.min(...series.map((s) => new Date(s.points[0].date).getTime()));
  const t1 = Date.now();
  const x = (t) => m.left + ((t - t0) / Math.max(1, t1 - t0)) * plotW;

  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Running grade per class over the term" });
  const step = niceStep((hi - lo) / 4);
  for (let v = lo; v <= hi + 1e-9; v += step) {
    if (v > lo) root.append(svg("line", { class: "gridline", x1: m.left, x2: W - m.right, y1: y(v), y2: y(v) }));
    root.append(svgText("tick", m.left - 6, y(v) + 4, `${v}%`, "end"));
  }
  for (let i = 0; i <= 4; i++) {
    const t = t0 + ((t1 - t0) * i) / 4;
    root.append(svgText("tick", x(t), H - 6, new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      i === 0 ? "start" : i === 4 ? "end" : "middle"));
  }
  root.append(svg("line", { class: "baseline", x1: m.left, x2: W - m.right, y1: m.top + plotH, y2: m.top + plotH }));

  const lines = [], ends = [];
  const valueAt = (s, t) => {
    let v = null;
    for (const p of s.points) if (new Date(p.date).getTime() <= t) v = p.percent;
    return v;
  };
  for (const s of series) {
    const color = courseColor[s.code] || "var(--text-2)";
    let d = "";
    s.points.forEach((p, i) => {
      const px = x(new Date(p.date).getTime());
      d += i === 0 ? `M${px},${y(p.percent)}` : ` H${px} V${y(p.percent)}`;
    });
    const last = s.points[s.points.length - 1];
    d += ` H${x(t1)}`;
    const path = svg("path", { d, class: "line" });
    path.style.stroke = color;
    root.append(path);
    lines.push(path);
    const dot = svg("circle", { cx: x(t1), cy: y(last.percent), r: 4, class: "dot-ring" });
    dot.style.fill = color;
    root.append(dot);
    ends.push({ s, y: y(last.percent), dot, value: last.percent });
    legend.append(el("span", { class: "legend-item" }, el("span", { class: "line-key", style: { background: color } }), s.code));
  }
  // Direct end labels only when they don't collide (otherwise legend + tooltip carry identity).
  const ys = ends.map((e) => e.y).sort((a, b) => a - b);
  const clear = ys.every((v, i) => i === 0 || v - ys[i - 1] >= 13);
  const labels = [];
  if (clear && series.length <= 4) {
    for (const e of ends) {
      const t = svgText("val", x(t1) + 9, e.y + 4, `${e.s.code} ${e.value.toFixed(0)}%`, "start");
      root.append(t);
      labels.push(t);
    }
  }

  // Crosshair: one tooltip listing every class at that date.
  const cross = svg("line", { class: "crosshair", y1: m.top, y2: m.top + plotH, visibility: "hidden" });
  const overlay = svg("rect", { class: "hit", x: m.left, y: m.top, width: plotW, height: plotH, tabindex: 0,
    "aria-label": "Grade trend. Hover or use arrow keys to read values." });
  root.append(cross, overlay);
  let cur = t1;
  const show = (t) => {
    cur = Math.max(t0, Math.min(t1, t));
    const px = x(cur);
    cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.setAttribute("visibility", "visible");
    const rect = cross.getBoundingClientRect();
    const rows = series.map((s) => [s, valueAt(s, cur)]).filter(([, v]) => v != null).sort((a, b) => b[1] - a[1]);
    const tip = document.querySelector(".tooltip");
    showTip(rect, "", new Date(cur).toLocaleDateString(undefined, { month: "short", day: "numeric" }), "transparent");
    tip.replaceChildren(
      el("div", { class: "tl", text: new Date(cur).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) }),
      ...rows.map(([s, v]) => el("div", { class: "tv" }, el("span", { class: "tk", style: { background: courseColor[s.code] } }),
        `${v.toFixed(1)}%`, el("span", { class: "tl", text: ` ${s.code}` }))));
  };
  const hide = () => { cross.setAttribute("visibility", "hidden"); hideTip(); };
  overlay.addEventListener("pointermove", (e) => {
    const box = root.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    show(t0 + ((px - m.left) / plotW) * (t1 - t0));
  });
  overlay.addEventListener("pointerleave", hide);
  overlay.addEventListener("focus", () => show(cur));
  overlay.addEventListener("blur", hide);
  overlay.addEventListener("keydown", (e) => {
    const stepMs = 86400000;
    if (e.key === "ArrowLeft") { show(cur - stepMs); e.preventDefault(); }
    if (e.key === "ArrowRight") { show(cur + stepMs); e.preventDefault(); }
  });

  container.append(root, tableView(
    series.flatMap((s) => s.points.map((p) => [s.code, shortDate(p.date.slice(0, 10)), p.after, `${p.percent}%`])),
    ["Class", "Date", "After", "Grade"]));
  return () => {
    lines.forEach((p, i) => {
      const len = p.getTotalLength();
      gsap.fromTo(p, { strokeDasharray: len, strokeDashoffset: len },
        { strokeDashoffset: 0, duration: 1.8, delay: i * 0.15, ease: "power2.inOut", clearProps: "strokeDasharray,strokeDashoffset" });
    });
    gsap.from([...ends.map((e) => e.dot), ...labels], { opacity: 0, scale: 0, transformOrigin: "50% 50%", duration: 0.4, delay: 1.8, ease: "back.out(2)", stagger: 0.08 });
  };
}

// --- projects and clubs ---------------------------------------------------------------------

function renderProjects(projects) {
  const box = $("projects");
  if (!projects.length) return emptyState(box, "No projects yet. Add one with + Add.");
  const pending = [];
  box.replaceChildren(...projects.map((p) => {
    const spark = p.repo ? el("div", { class: "spark" }) : null;
    const next = { active: ["paused", "Pause"], paused: ["active", "Resume"], done: ["active", "Reopen"] }[p.status];
    const toggle = el("button", { class: "ghost small", type: "button", text: next[1] });
    toggle.addEventListener("click", () => act(() => api(`/projects/${p.id}`, { method: "PATCH", body: JSON.stringify({ status: next[0] }) })));
    const done = p.status !== "done" ? el("button", { class: "ghost small", type: "button", text: "Done" }) : null;
    if (done) done.addEventListener("click", () => act(() => api(`/projects/${p.id}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) })));
    const node = el("div", { class: `project ${p.status}` },
      el("div", { class: "project-head" }, el("b", { text: p.name }), pill(p.status)),
      p.description ? el("p", { class: "muted", text: p.description }) : null,
      el("p", { class: "project-meta" },
        p.repo ? el("span", { text: `${p.repo} · ${plural(p.commits_30d, "commit")} in 30 days` }) : el("span", { class: "muted", text: "No repo linked" }),
        p.days_left != null ? el("span", { text: p.days_left >= 0 ? ` · target in ${plural(p.days_left, "day")}` : ` · ${plural(-p.days_left, "day")} past target` }) : null),
      spark,
      el("div", { class: "project-actions" }, toggle, done));
    if (spark) pending.push([spark, p.commits_per_day]);
    return node;
  }));
  // Draw sparklines once they're in the page, so they can measure their width.
  const sparks = pending.map(([node, values]) => sparkline(node, values, "var(--github)"));
  return () => {
    gsap.from(box.children, { opacity: 0, y: 14, duration: 0.5, stagger: 0.08, ease: "power2.out" });
    sparks.forEach((a) => a && a());
  };
}

function renderClubs(meetings, clubs) {
  const box = $("clubs");
  if (!clubs.length) return emptyState(box, "No clubs yet. Add one with + Add.");
  const rows = meetings.map((m) => {
    const d = new Date(m.starts_at);
    const actions = el("span");
    if (m.status === "upcoming" || m.status === "attended") {
      const skip = el("button", { class: "ghost small", type: "button", text: "Skip" });
      skip.addEventListener("click", () => act(() => api(`/clubs/${m.club_id}/skip`, { method: "POST", body: JSON.stringify({ date: m.date }) })));
      actions.append(skip);
    } else if (m.status === "skipped" || m.status === "cancelled") {
      const undo = el("button", { class: "ghost small", type: "button", text: "Undo" });
      undo.addEventListener("click", () => act(() => api(`/clubs/${m.club_id}/marks/${m.date}`, { method: "DELETE" })));
      actions.append(undo);
    }
    return el("li", {},
      el("span", { class: "time", text: `${d.toLocaleDateString(undefined, { weekday: "short" })} ${m.start_time}` }),
      el("span", { class: "name" }, el("b", { text: m.club }), m.title ? el("span", { class: "muted", text: ` · ${m.title}` }) : null),
      pill(m.status), actions);
  });
  const stats = clubs.map((c) => el("li", {},
    el("b", { text: c.name }), c.role ? el("span", { class: "muted", text: ` · ${c.role}` }) : null,
    el("span", { class: "muted", text: c.attendance_rate == null ? " · no meetings yet"
      : ` · ${Math.round(c.attendance_rate * 100)}% attended (${plural(c.skipped, "skip")})` })));
  box.replaceChildren(
    rows.length ? el("ol", { class: "meetings" }, rows) : el("p", { class: "empty", text: "No meetings in the next 7 days." }),
    el("ul", { class: "club-stats" }, stats));
  return () => gsap.from([...box.querySelectorAll(".meetings li, .club-stats li")], { opacity: 0, x: -12, duration: 0.4, stagger: 0.05 });
}

// --- add panel -----------------------------------------------------------------------------

function setupAddPanel() {
  const panel = $("add-panel");
  const toggle = $("add-toggle");
  toggle.addEventListener("click", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      const due = new Date(); due.setDate(due.getDate() + 1); due.setHours(23, 59, 0, 0);
      const local = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      const input = panel.querySelector('[name="due_at"]');
      if (!input.value) input.value = local;
      if (MOTION) gsap.from(panel, { opacity: 0, y: -10, duration: 0.35, ease: "power2.out", clearProps: "all" });
      panel.querySelector("form:not([hidden]) input").focus();
    }
  });
  for (const tab of panel.querySelectorAll('[role="tab"]')) {
    tab.addEventListener("click", () => {
      for (const t of panel.querySelectorAll('[role="tab"]')) t.setAttribute("aria-selected", String(t === tab));
      for (const f of panel.querySelectorAll("form")) f.hidden = f.dataset.form !== tab.dataset.tab;
      $("add-error").textContent = "";
    });
  }
  const submit = (form, path, build) => form.addEventListener("submit", async (event) => {
    event.preventDefault();
    $("add-error").textContent = "";
    try {
      await api(path, { method: "POST", body: JSON.stringify(build(new FormData(form))) });
      form.reset();
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      await loadAll();
    } catch (e) {
      if (e instanceof Unauthorized) return showLogin(e.message);
      $("add-error").textContent = e.message;
    }
  });
  const opt = (v) => (v === "" || v == null ? null : v);
  submit($("form-assignment"), "/school/assignments", (f) => ({
    course: opt(f.get("course")), title: f.get("title"), kind: f.get("kind"),
    due_at: new Date(f.get("due_at")).toISOString(),
    points_possible: f.get("points_possible") ? Number(f.get("points_possible")) : null,
    category: opt(f.get("category")),
  }));
  submit($("form-project"), "/projects", (f) => ({
    name: f.get("name"), repo: opt(f.get("repo")), target_date: opt(f.get("target_date")), description: opt(f.get("description")),
  }));
  submit($("form-club"), "/clubs", (f) => ({
    name: f.get("name"), role: opt(f.get("role")), days: f.getAll("days"),
    start_time: opt(f.get("start_time")), end_time: opt(f.get("end_time")),
  }));
}

// --- loading ---------------------------------------------------------------------------------

async function loadAll() {
  document.body.classList.add("loading");
  const calls = {
    overview: api("/school/overview"),
    upcoming: api("/school/upcoming?days=14"),
    habits: api("/school/habits"),
    grades: api("/school/grades"),
    history: api("/school/grades/history"),
    projects: api("/projects"),
    clubs: api("/clubs"),
    meetings: api("/clubs/upcoming?days=7"),
  };
  const keys = Object.keys(calls);
  const settled = await Promise.allSettled(Object.values(calls));
  document.body.classList.remove("loading");
  const data = {}, errors = {};
  settled.forEach((r, i) => { if (r.status === "fulfilled") data[keys[i]] = r.value; else errors[keys[i]] = r.reason; });
  const bad = Object.values(errors).find((e) => e instanceof Unauthorized || e.status === 503);
  if (bad) return showLogin(bad.message);

  lastData = data;
  courseColor = {};
  (data.overview ? data.overview.courses : []).forEach((c, i) => { courseColor[c.code] = COURSE_COLORS[i % COURSE_COLORS.length]; });
  $("course-select").replaceChildren(el("option", { value: "", text: "No class" }),
    ...(data.overview ? data.overview.courses : []).map((c) => el("option", { value: c.code, text: `${c.code} · ${c.name}` })));

  showApp();
  const t = data.overview && data.overview.totals;
  const parts = [];
  if (t) {
    parts.push(`${plural(t.due_this_week, "thing")} due this week`);
    if (t.overdue) parts.push(`${t.overdue} overdue`);
    if (t.median_lead) parts.push(`you usually submit ${t.median_lead}`);
  }
  renderHeader("School", parts.join(" · "));
  renderTiles(data);

  if (data.upcoming) reveal($("due").closest(".card"), renderDue(data.upcoming)); else cardError("due", errors.upcoming);
  if (data.overview) renderClassCards(data.overview, data.grades || []); else cardError("class-cards", errors.overview);
  if (data.habits) renderHabits(data.habits); else cardError("chart-habits", errors.habits);
  if (data.history) reveal($("chart-grades").closest(".card"), gradeTrend($("chart-grades"), data.history));
  else cardError("chart-grades", errors.history);
  if (data.projects) reveal($("projects").closest(".card"), renderProjects(data.projects)); else cardError("projects", errors.projects);
  if (data.clubs && data.meetings) reveal($("clubs").closest(".card"), renderClubs(data.meetings, data.clubs));
  else cardError("clubs", errors.clubs || errors.meetings);

  const failed = Object.keys(errors);
  $("page-error").hidden = !failed.length;
  $("page-error").textContent = failed.length ? `Some parts didn't load (${failed.join(", ")}). Is the API running?` : "";
  if (MOTION && window.ScrollTrigger) ScrollTrigger.refresh();
  state.firstLoad = false;

  clearInterval(tickTimer);
  tickTimer = setInterval(tickCountdowns, 30_000);
}

function setup() {
  setupAddPanel();
  $("refresh").addEventListener("click", () => {
    if (MOTION) gsap.fromTo("#refresh", { rotate: 0 }, { rotate: 360, duration: 0.6, ease: "power2.inOut", clearProps: "transform" });
    loadAll();
  });
  let lastWidth = window.innerWidth, timer;
  window.addEventListener("resize", () => {
    if (window.innerWidth === lastWidth || !lastData) return;
    lastWidth = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (lastData.habits) renderHabits(lastData.habits);
      if (lastData.history) gradeTrend($("chart-grades"), lastData.history);
    }, 150);
  });
  initPage(loadAll);
}

setup();
