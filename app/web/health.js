"use strict";

// Health: workouts (manual + Strava) and a meal tracker. Shared helpers live in common.js.

import {
  $, el, api, Unauthorized, MOTION, nf, plural, fmtMinutes, shortDate, longDate, parseDay, relTime, emptyState,
  columnChart, hbarChart, reveal, makeTiles, loadMany, finishRender, wireRefresh, wireAddPanel, wireForm, act,
  initPage, renderHeader, cardError, opt, localInputValue, showLogin,
} from "./common.js";

const MEAL_ICONS = { breakfast: "☀︎", lunch: "◐", dinner: "☾", snack: "•" };
let lastData = null;

const reload = () => loadAll();

// --- meals ----------------------------------------------------------------------------------

function renderMealsToday(meals) {
  const box = $("meals-today");
  const t = meals.today;
  const totals = el("p", { class: "totals" },
    el("b", { text: t.calories ? `${nf.format(t.calories)} kcal` : "– kcal" }), " · ",
    el("b", { text: t.protein_g ? `${nf.format(t.protein_g)} g protein` : "– protein" }), " · ",
    plural(t.meals.length, "meal"),
    meals.average.calories ? el("span", { class: "muted", text: ` · you average ${nf.format(meals.average.calories)} kcal` }) : null);
  if (!t.meals.length) {
    box.replaceChildren(totals, el("p", { class: "empty", text: "Nothing logged today. Use + Log to add a meal." }));
    return null;
  }
  const rows = t.meals.map((m) => {
    const del = el("button", { class: "ghost small icon-btn", type: "button", "aria-label": `Delete ${m.description}`, text: "✕" });
    del.addEventListener("click", () => act(() => api(`/meals/${m.id}`, { method: "DELETE" }), reload));
    const facts = [m.calories != null ? `${nf.format(m.calories)} kcal` : null, m.protein_g != null ? `${nf.format(m.protein_g)} g` : null]
      .filter(Boolean).join(" · ");
    return el("li", { class: "meal-row" },
      el("span", { class: "meal-icon", "aria-hidden": "true", text: MEAL_ICONS[m.kind] || "•" }),
      el("span", { class: "meal-main" }, el("b", { text: m.description }),
        el("small", { text: `${m.kind} · ${new Date(m.eaten_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` })),
      el("span", { class: "muted", text: facts }), del);
  });
  box.replaceChildren(totals, el("ol", { class: "rows" }, rows));
  return () => gsap.from(rows, { opacity: 0, y: 10, duration: 0.4, stagger: 0.06, ease: "power2.out" });
}

function renderMealChart(meals) {
  const anim = columnChart($("chart-meals"), meals.per_day.map((d) => ({
    label: longDate(parseDay(d.date)), short: shortDate(d.date), value: d.calories,
  })), {
    color: "var(--meals)", format: (v) => `${nf.format(Math.round(v))} kcal`, empty: "Add calories to meals to see this.",
    title: "Calories per day, last 14 days", headers: ["Day", "Calories"], xEvery: 3,
  });
  if (meals.average.protein_g) $("chart-meals-sub").textContent = `Last 14 days · avg ${nf.format(meals.average.protein_g)} g protein on logged days`;
  return anim;
}

// --- workouts ---------------------------------------------------------------------------------

function renderWorkoutCharts(wk) {
  const a1 = columnChart($("chart-workouts"), wk.per_week.map((w) => ({
    label: `Week of ${shortDate(w.week_of)}`, short: shortDate(w.week_of), value: w.workouts,
  })), {
    color: "var(--health)", format: (v) => plural(v, "workout"), empty: "No workouts in the last 12 weeks. Use + Log.",
    title: "Workouts per week, last 12 weeks", headers: ["Week", "Workouts"], xEvery: 2,
  });
  const types = Object.entries(wk.by_type).map(([type, v]) => ({ label: type, value: v.minutes }))
    .sort((a, b) => b.value - a.value);
  const a2 = hbarChart($("chart-types"), types, { color: "var(--health)", format: fmtMinutes, empty: "No workouts yet." });
  return [a1, a2];
}

function renderPRs(prs) {
  const box = $("prs");
  const blocks = [];
  if (prs.lifts.length) {
    blocks.push(el("h4", { text: "Heaviest lifts" }), el("ol", { class: "rows" }, prs.lifts.map((l) =>
      el("li", { class: "pr-row" }, el("span", { text: l.exercise }),
        el("b", { text: `${nf.format(l.weight_kg)} kg${l.reps ? ` × ${l.reps}` : ""}` }),
        el("small", { class: "muted", text: shortDate(l.date) })))));
  }
  const longest = Object.entries(prs.longest).filter(([, v]) => v.distance);
  if (longest.length) {
    blocks.push(el("h4", { text: "Longest" }), el("ol", { class: "rows" }, longest.map(([type, v]) =>
      el("li", { class: "pr-row" }, el("span", { text: type }), el("b", { text: `${v.distance.km} km` }),
        el("small", { class: "muted", text: shortDate(v.distance.date) })))));
  }
  if (prs.fastest_run_5k_plus) {
    const f = prs.fastest_run_5k_plus;
    blocks.push(el("h4", { text: "Fastest run (5 km+)" }),
      el("p", { class: "pr-row" }, el("b", { text: f.pace }), el("span", { class: "muted", text: ` · ${f.km} km · ${shortDate(f.date)}` })));
  }
  if (!blocks.length) return emptyState(box, "Log lifts with weights, or runs, to see records.");
  box.replaceChildren(...blocks);
  return () => gsap.from(box.querySelectorAll(".pr-row"), { opacity: 0, x: -10, duration: 0.4, stagger: 0.05 });
}

function renderWorkouts(list) {
  const box = $("workouts");
  if (!list.length) return emptyState(box, "No workouts yet. Use + Log, or connect Strava.");
  const rows = list.map((w) => {
    const facts = [fmtMinutes(w.duration_min), w.distance_km ? `${w.distance_km} km` : null, w.pace, w.avg_hr ? `${Math.round(w.avg_hr)} bpm` : null]
      .filter(Boolean).join(" · ");
    const ex = w.exercises.length ? w.exercises.map((e) => `${e.name}${e.weight_kg ? ` ${nf.format(e.weight_kg)} kg` : ""}${e.sets && e.reps ? ` ${e.sets}×${e.reps}` : ""}`).join(", ") : null;
    const actions = el("span", { class: "row-actions" }, el("span", { class: "chip", text: w.source === "strava" ? "Strava" : "Manual" }));
    if (w.source === "manual") {
      const del = el("button", { class: "ghost small icon-btn", type: "button", "aria-label": `Delete ${w.name || w.type}`, text: "✕" });
      del.addEventListener("click", () => { if (confirm("Delete this workout?")) act(() => api(`/workouts/${w.id}`, { method: "DELETE" }), reload); });
      actions.append(del);
    }
    return el("li", { class: "workout-row" },
      el("span", { class: "w-type", text: w.type }),
      el("span", { class: "w-main" }, el("b", { text: w.name || w.type[0].toUpperCase() + w.type.slice(1) }),
        el("small", { text: `${relTime(w.started_at)} · ${facts}` }), ex ? el("small", { class: "muted", text: ex }) : null),
      actions);
  });
  box.replaceChildren(...rows);
  return () => gsap.from(rows, { opacity: 0, y: 10, duration: 0.4, stagger: 0.04 });
}

// --- forms ---------------------------------------------------------------------------------------

function exerciseRow() {
  const remove = el("button", { class: "ghost small icon-btn", type: "button", "aria-label": "Remove exercise", text: "✕" });
  const row = el("div", { class: "exercise-row" },
    el("input", { name: "ex_name", placeholder: "Exercise", maxlength: 60, "aria-label": "Exercise name" }),
    el("input", { name: "ex_sets", type: "number", min: 0, placeholder: "Sets", "aria-label": "Sets" }),
    el("input", { name: "ex_reps", type: "number", min: 0, placeholder: "Reps", "aria-label": "Reps" }),
    el("input", { name: "ex_weight", type: "number", min: 0, step: "any", placeholder: "kg", "aria-label": "Weight in kg" }),
    remove);
  remove.addEventListener("click", () => row.remove());
  return row;
}

function setupForms() {
  wireAddPanel((panel) => {
    for (const name of ["eaten_at", "started_at"]) {
      const input = panel.querySelector(`[name="${name}"]`);
      if (input && !input.value) input.value = localInputValue();
    }
  });
  $("add-exercise").addEventListener("click", () => {
    const row = exerciseRow();
    $("exercise-rows").append(row);
    if (MOTION) gsap.from(row, { opacity: 0, y: -6, duration: 0.25 });
    row.querySelector("input").focus();
  });
  const when = (v) => (v ? new Date(v).toISOString() : null);
  const num = (v) => (v === "" || v == null ? null : Number(v));
  wireForm($("form-meal"), "/meals", (f) => ({
    kind: f.get("kind"), description: f.get("description"), calories: num(f.get("calories")),
    protein_g: num(f.get("protein_g")), eaten_at: when(f.get("eaten_at")),
  }), reload);
  wireForm($("form-workout"), "/workouts", (f) => {
    const names = f.getAll("ex_name"), sets = f.getAll("ex_sets"), reps = f.getAll("ex_reps"), kg = f.getAll("ex_weight");
    const exercises = names.map((n, i) => ({ name: n.trim(), sets: num(sets[i]), reps: num(reps[i]), weight_kg: num(kg[i]) }))
      .filter((e) => e.name);
    $("exercise-rows").replaceChildren();
    return {
      type: f.get("type"), name: opt(f.get("name")), duration_min: Number(f.get("duration_min")),
      distance_km: num(f.get("distance_km")), started_at: when(f.get("started_at")), notes: opt(f.get("notes")), exercises,
    };
  }, reload);
  $("sync-strava").addEventListener("click", async () => {
    const btn = $("sync-strava");
    btn.disabled = true;
    btn.textContent = "Syncing…";
    try {
      const r = await api("/sync/strava", { method: "POST" });
      btn.textContent = r.status === "skipped" ? "Strava not connected" : "Synced";
      if (r.status !== "skipped") await loadAll();
    } catch (e) {
      if (e instanceof Unauthorized) return showLogin(e.message);
      btn.textContent = "Sync failed";
    } finally {
      setTimeout(() => { btn.disabled = false; btn.textContent = "Sync Strava"; }, 2500);
    }
  });
}

// --- loading -------------------------------------------------------------------------------------

async function loadAll() {
  const res = await loadMany({
    wk: api("/workouts/stats?weeks=12"),
    prs: api("/workouts/prs"),
    workouts: api("/workouts?limit=15"),
    meals: api("/meals/summary?days=14"),
  });
  if (!res) return;
  const { data, errors } = res;
  lastData = data;
  const wk = data.wk, meals = data.meals;
  const week = wk && wk.per_week.length ? wk.per_week[wk.per_week.length - 1] : null;
  const parts = [];
  if (week) parts.push(`${plural(week.workouts, "workout")} this week`);
  if (meals) parts.push(`${plural(meals.today.meals.length, "meal")} logged today`);
  if (wk && wk.current_streak_weeks) parts.push(`${wk.current_streak_weeks}-week streak`);
  renderHeader("Health", parts.join(" · "));

  makeTiles($("tiles"), [
    { label: "Workouts this week", color: "var(--health)", value: week ? week.workouts : null, format: (v) => nf.format(Math.round(v)),
      sub: wk && wk.current_streak_weeks ? `${wk.current_streak_weeks}-week streak` : "Start a streak", trend: wk ? wk.per_week.map((w) => w.workouts) : null },
    { label: "Active time this week", color: "var(--health)", value: week ? week.minutes : null, format: fmtMinutes,
      sub: wk ? `${fmtMinutes(wk.total_minutes)} in 12 weeks` : "", trend: wk ? wk.per_week.map((w) => w.minutes) : null },
    { label: "Calories today", color: "var(--meals)", value: meals ? meals.today.calories : null, format: (v) => `${nf.format(Math.round(v))}`,
      sub: meals && meals.average.calories ? `Avg ${nf.format(meals.average.calories)} kcal` : "kcal from logged meals",
      trend: meals ? meals.per_day.map((d) => d.calories) : null },
    { label: "Protein today", color: "var(--meals)", value: meals ? meals.today.protein_g : null, format: (v) => `${nf.format(Math.round(v))} g`,
      sub: meals && meals.average.protein_g ? `Avg ${nf.format(meals.average.protein_g)} g` : "From logged meals",
      trend: meals ? meals.per_day.map((d) => d.protein_g) : null },
  ]);

  if (meals) {
    reveal($("meals-today").closest(".card"), renderMealsToday(meals));
    reveal($("chart-meals").closest(".card"), renderMealChart(meals), 0.1);
  } else { cardError("meals-today", errors.meals); cardError("chart-meals", errors.meals); }
  if (wk) {
    const [a1, a2] = renderWorkoutCharts(wk);
    reveal($("chart-workouts").closest(".card"), a1);
    reveal($("chart-types").closest(".card"), a2);
  } else cardError("chart-workouts", errors.wk);
  if (data.prs) reveal($("prs").closest(".card"), renderPRs(data.prs), 0.1); else cardError("prs", errors.prs);
  if (data.workouts) reveal($("workouts").closest(".card"), renderWorkouts(data.workouts)); else cardError("workouts", errors.workouts);
  finishRender();
}

function setup() {
  setupForms();
  wireRefresh(loadAll);
  let lastWidth = window.innerWidth, timer;
  window.addEventListener("resize", () => {
    if (window.innerWidth === lastWidth || !lastData) return;
    lastWidth = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (lastData.wk) renderWorkoutCharts(lastData.wk);
      if (lastData.meals) renderMealChart(lastData.meals);
    }, 150);
  });
  initPage(loadAll);
}

setup();
