"use strict";

// Spending: what you spend by category, against optional monthly budgets.
// Amounts show in US dollars; change CURRENCY if you use something else.

import {
  $, el, api, MOTION, emptyState, columnChart, hbarChart, reveal, makeTiles, loadMany, finishRender,
  wireRefresh, wireAddPanel, wireForm, act, initPage, renderHeader, cardError, opt, shortDate, parseDay, longDate,
} from "./common.js";

const CURRENCY = "USD";
const money = new Intl.NumberFormat(undefined, { style: "currency", currency: CURRENCY });
const money0 = new Intl.NumberFormat(undefined, { style: "currency", currency: CURRENCY, maximumFractionDigits: 0 });
const reload = () => loadAll();

let month = null; // "YYYY-MM"; null = this month
let lastData = null;

function monthBounds(m) {
  const [y, mo] = m.split("-").map(Number);
  const last = new Date(y, mo, 0).getDate();
  return [`${m}-01`, `${m}-${String(last).padStart(2, "0")}`];
}

function shiftMonth(m, delta) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function monthName(m) {
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function budgetTone(used) {
  if (used == null) return null;
  if (used > 1) return ["critical", "✕", "Over"];
  if (used >= 0.8) return ["warning", "!", "Close"];
  return ["good", "✓", "On track"];
}

function renderBudgets(s) {
  $("month-label").textContent = monthName(s.month);
  const box = $("budgets");
  const rows = [];
  if (s.budget_total) rows.push({ category: "Everything", amount: s.total, budget: s.budget_total, used: s.total / s.budget_total, total: true });
  rows.push(...s.by_category);
  if (!rows.length) return emptyState(box, "No spending this month. Use + Expense to log something.");
  const maxAmount = Math.max(...rows.map((r) => r.amount), 1);
  const fills = [];
  box.replaceChildren(...rows.map((r) => {
    const tone = budgetTone(r.used);
    const width = r.budget ? Math.min(1, r.used) : r.amount / maxAmount;
    const fill = el("div", { style: { width: `${width * 100}%`, background: tone ? `var(--${tone[0] === "good" ? "spending" : tone[0]})` : "var(--axis)" } });
    fills.push(fill);
    return el("div", { class: `budget-row${r.total ? " total" : ""}` },
      el("div", { class: "budget-head" },
        el("b", { text: r.category[0].toUpperCase() + r.category.slice(1) }),
        el("span", {}, el("b", { text: money.format(r.amount) }),
          el("span", { class: "muted", text: r.budget ? ` of ${money0.format(r.budget)}` : " · no budget" }))),
      el("div", { class: "meter" }, fill),
      tone ? el("div", { class: "budget-foot" },
        el("span", { class: "muted", text: r.used > 1 ? `${money.format(r.amount - r.budget)} over` : `${money.format(r.budget - r.amount)} left` }),
        el("span", { class: `pill ${tone[0]}` }, el("span", { class: "icon", "aria-hidden": "true", text: tone[1] }), tone[2])) : null);
  }));
  return () => gsap.from(fills, { width: 0, duration: 1.1, ease: "power3.out", stagger: 0.06 });
}

function renderBudgetEditor(s, budgets, categories) {
  const form = $("budget-form");
  const cats = [...new Set([...Object.keys(budgets).filter((c) => c !== "total"), ...s.by_category.map((c) => c.category), ...categories.slice(0, 8)])];
  form.replaceChildren(
    el("p", { class: "muted", text: "Monthly limits. Leave blank for no budget." }),
    el("div", { class: "budget-inputs" },
      el("label", {}, "Total", el("input", { name: "total", type: "number", min: 1, step: "any", value: budgets.total ?? "" })),
      ...cats.map((c) => el("label", {}, c, el("input", { name: c, type: "number", min: 1, step: "any", value: budgets[c] ?? "" })))),
    el("div", { class: "row-actions" }, el("button", { type: "submit", text: "Save budgets" })));
}

function renderExpenses(list) {
  const box = $("expenses");
  if (!list.length) return emptyState(box, "No expenses this month.");
  const rows = list.map((e) => {
    const del = el("button", { class: "ghost small icon-btn", type: "button", "aria-label": `Delete ${money.format(e.amount)} ${e.category}`, text: "✕" });
    del.addEventListener("click", () => act(() => api(`/spending/expenses/${e.id}`, { method: "DELETE" }), reload));
    return el("li", { class: "expense-row" },
      el("span", { class: "m-date" }, el("b", { text: parseDay(e.spent_on).toLocaleDateString(undefined, { day: "numeric" }) }),
        el("small", { text: parseDay(e.spent_on).toLocaleDateString(undefined, { month: "short" }) })),
      el("span", { class: "e-main" }, el("b", { text: e.note || e.category }), el("small", { class: "chip", text: e.category })),
      el("b", { class: "amount", text: money.format(e.amount) }), del);
  });
  box.replaceChildren(...rows);
  return () => gsap.from(rows, { opacity: 0, y: 8, duration: 0.35, stagger: 0.03 });
}

function renderCharts(s, months) {
  const a1 = columnChart($("chart-days"), s.per_day.map((d) => ({ label: longDate(parseDay(d.date)), short: shortDate(d.date), value: d.amount })), {
    color: "var(--spending)", format: (v) => money.format(v), empty: "Nothing spent this month yet.",
    title: "Spending per day this month", headers: ["Day", "Spent"], xEvery: 5,
  });
  const a2 = hbarChart($("chart-cats"), s.by_category.filter((c) => c.amount > 0).map((c) => ({ label: c.category, value: c.amount })),
    { color: "var(--spending)", format: (v) => money0.format(v), empty: "Nothing spent this month yet." });
  const a3 = months ? columnChart($("chart-months"), months.map((m) => ({ label: monthName(m.month), short: monthName(m.month).slice(0, 3), value: m.total })), {
    color: "var(--spending)", format: (v) => money0.format(v), empty: "No spending logged yet.",
    title: "Spending per month", headers: ["Month", "Spent"], xEvery: 1,
  }) : null;
  return [a1, a2, a3];
}

async function loadAll() {
  const now = new Date();
  month = month || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const [from, to] = monthBounds(month);
  const res = await loadMany({
    summary: api(`/spending/summary?month=${month}`),
    months: api("/spending/months?n=6"),
    expenses: api(`/spending/expenses?from=${from}&to=${to}&limit=60`),
    budgets: api("/spending/budgets"),
    categories: api("/spending/categories"),
  });
  if (!res) return;
  const { data, errors } = res;
  lastData = data;
  const s = data.summary;
  if (data.categories) $("category-list").replaceChildren(...data.categories.map((c) => el("option", { value: c })));
  if (!s) { cardError("budgets", errors.summary); finishRender(); return; }

  const isThisMonth = month === `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const diff = s.total - s.previous_month_same_point;
  renderHeader("Spending", `${money.format(s.total)} in ${monthName(s.month)}${s.budget_total ? ` of ${money0.format(s.budget_total)}` : ""}` +
    (isThisMonth && s.total ? ` · on pace for ${money0.format(s.projected_total)}` : ""));
  makeTiles($("tiles"), [
    { label: isThisMonth ? "Spent this month" : "Spent", color: "var(--spending)", value: s.total, format: (v) => money.format(v),
      sub: s.budget_total ? `of ${money0.format(s.budget_total)} budget` : `${s.count} expenses`,
      meter: s.budget_total ? s.total / s.budget_total : null, meterColor: s.budget_total && s.total > s.budget_total ? "var(--critical)" : "var(--spending)" },
    { label: isThisMonth ? "On pace for" : "Month total", color: "var(--spending)", value: s.projected_total, format: (v) => money0.format(v),
      sub: isThisMonth ? "If you keep spending like this" : monthName(s.month),
      tone: s.budget_total && s.projected_total > s.budget_total ? "critical" : null },
    { label: "Per day", color: "var(--spending)", value: s.daily_average, format: (v) => money.format(v), sub: "Average so far",
      trend: s.per_day.map((d) => d.amount) },
    { label: "Vs last month", color: "var(--spending)", value: null,
      text: s.previous_month_same_point ? `${diff >= 0 ? "+" : "−"}${money0.format(Math.abs(diff))}` : "–",
      sub: s.previous_month_same_point ? (isThisMonth ? `${money0.format(s.previous_month_same_point)} by this point last month`
        : `Last month: ${money0.format(s.previous_month_total)}`) : "No spending last month",
      trend: data.months ? data.months.map((m) => m.total) : null },
  ]);
  reveal($("budgets").closest(".card"), renderBudgets(s));
  renderBudgetEditor(s, data.budgets || {}, data.categories || []);
  const [a1, a2, a3] = renderCharts(s, data.months);
  reveal($("chart-days").closest(".card"), a1);
  reveal($("chart-cats").closest(".card"), a2);
  reveal($("chart-months").closest(".card"), a3, 0.1);
  if (data.expenses) reveal($("expenses").closest(".card"), renderExpenses(data.expenses)); else cardError("expenses", errors.expenses);
  $("expenses-h").textContent = isThisMonth ? "Recent expenses" : `Expenses in ${monthName(s.month)}`;
  $("next-month").disabled = isThisMonth;
  finishRender();
}

function setup() {
  wireAddPanel((panel) => {
    const d = panel.querySelector('[name="spent_on"]');
    if (!d.value) d.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  });
  wireForm($("form-expense"), "/spending/expenses", (f) => ({
    amount: Number(f.get("amount")), category: f.get("category"), note: opt(f.get("note")), spent_on: opt(f.get("spent_on")),
  }), reload);
  $("prev-month").addEventListener("click", () => { month = shiftMonth(month, -1); loadAll(); });
  $("next-month").addEventListener("click", () => { month = shiftMonth(month, 1); loadAll(); });
  $("edit-budgets").addEventListener("click", () => {
    const form = $("budget-form");
    form.hidden = !form.hidden;
    $("edit-budgets").textContent = form.hidden ? "Edit budgets" : "Close";
    if (!form.hidden && MOTION) gsap.from(form, { opacity: 0, y: -8, duration: 0.3 });
  });
  $("budget-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const body = {};
    for (const [k, v] of new FormData($("budget-form"))) if (v !== "") body[k] = Number(v);
    act(async () => {
      await api("/spending/budgets", { method: "PUT", body: JSON.stringify(body) });
      $("budget-form").hidden = true;
      $("edit-budgets").textContent = "Edit budgets";
    }, reload);
  });
  wireRefresh(loadAll);
  let lastWidth = window.innerWidth, timer;
  window.addEventListener("resize", () => {
    if (window.innerWidth === lastWidth || !lastData || !lastData.summary) return;
    lastWidth = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => renderCharts(lastData.summary, lastData.months), 150);
  });
  initPage(loadAll);
}

setup();
