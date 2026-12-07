"use strict";

// Home: an overview of today across every page. (Layout to be decided; this is a first pass.)

import {
  $, el, api, Unauthorized, MOTION, SOURCES, REASONS, fmtMinutes, plural, relTime, emptyState, pill,
  showLogin, initPage, renderHeader, greeting, reveal, makeTiles, loadMany, finishRender, wireRefresh,
  renderNowPlaying, hasKey,
} from "./common.js";

let feedNext = null;
let spotifyConnected = true; // false after "not connected", so we stop polling until the next full load

const money = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
const money0 = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function renderClasses(day) {
  const box = $("classes");
  if (day.holiday) return emptyState(box, `No classes: ${day.holiday}.`);
  if (!day.classes.length) return emptyState(box, "No classes today.");
  const rows = day.classes.map((c) => {
    const row = el("div", { class: "class-row" },
      el("span", { class: "time", text: `${c.start_time}–${c.end_time}` }),
      el("span", { class: "name" }, el("b", { text: c.code }), " ", el("span", { text: c.name })),
      el("span", {}, pill(c.status), c.reason ? el("span", { class: "muted", text: ` ${c.reason}` }) : null));
    if (c.status === "upcoming" || c.status === "attended") {
      const actions = el("div", { class: "class-actions" });
      const open = el("button", { class: "ghost small", type: "button", text: "Log a skip" });
      open.addEventListener("click", () => {
        const select = el("select", { "aria-label": `Reason for skipping ${c.code}` },
          el("option", { value: "", text: "No reason" }),
          REASONS.map((r) => el("option", { value: r, text: r })));
        const confirm = el("button", { class: "small", type: "button", text: `Skip ${c.code}` });
        const cancel = el("button", { class: "ghost small", type: "button", text: "Cancel" });
        const msg = el("span", { class: "error" });
        confirm.addEventListener("click", async () => {
          confirm.disabled = true;
          try {
            await api(`/classes/${encodeURIComponent(c.code)}/skip`, {
              method: "POST",
              body: JSON.stringify({ date: day.date, reason: select.value || null }),
            });
            await loadAll();
          } catch (e) {
            if (e instanceof Unauthorized) return showLogin(e.message);
            msg.textContent = e.message;
            confirm.disabled = false;
          }
        });
        cancel.addEventListener("click", () => actions.replaceChildren(open));
        actions.replaceChildren(select, confirm, cancel, msg);
        if (MOTION) gsap.from(actions.children, { opacity: 0, x: -8, duration: 0.3, stagger: 0.05 });
        select.focus();
      });
      actions.append(open);
      row.append(actions);
    }
    return row;
  });
  box.replaceChildren(...rows);
  return () => gsap.from(rows, { opacity: 0, x: -16, duration: 0.5, ease: "power2.out", stagger: 0.08 });
}

function countdown(seconds) {
  const s = Math.abs(seconds), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  const text = d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
  return seconds < 0 ? `${text} overdue` : `in ${text}`;
}

function renderDue(up) {
  const list = $("due");
  const items = [...up.overdue, ...up.upcoming.filter((a) => !a.submitted_at)].slice(0, 6);
  if (!items.length) return emptyState(list, "Nothing due in the next two weeks.");
  const rows = items.map((a) => {
    const tone = a.status === "overdue" ? "critical" : a.seconds_left < 86400 ? "critical" : a.seconds_left < 3 * 86400 ? "warning" : "neutral";
    return el("li", {},
      el("span", { class: `countdown ${tone}` }, el("span", { class: "icon", "aria-hidden": "true", text: tone === "neutral" ? "○" : tone === "warning" ? "◷" : "!" }),
        countdown(a.seconds_left)),
      el("span", { class: "due-title" }, el("b", { text: a.title }), a.course ? el("small", { text: `${a.course} · ${a.kind}` }) : el("small", { text: a.kind })));
  });
  list.replaceChildren(...rows);
  return () => gsap.from(rows, { opacity: 0, x: -16, duration: 0.45, stagger: 0.06, ease: "power2.out" });
}

function feedItem(e) {
  const src = SOURCES[e.source] || { label: e.source, color: "var(--text-2)" };
  let detail = null;
  if (e.source === "github" && e.data.repo) detail = e.data.repo;
  if (e.source === "spotify" && e.data.album) detail = e.data.album;
  return el("li", {},
    el("span", { class: "src" }, el("span", { class: "dot", style: { background: src.color } }), src.label),
    el("span", { class: "title" }, e.title, detail ? el("small", { text: detail }) : null),
    el("time", { datetime: e.occurred_at, title: new Date(e.occurred_at).toLocaleString(), text: relTime(e.occurred_at) }));
}

function renderFeed(page, append) {
  const list = $("feed");
  if (!append) list.replaceChildren();
  if (!append && !page.items.length) {
    list.append(el("li", { class: "empty" }, "Nothing here yet. Data shows up as your syncs run."));
  }
  const items = page.items.map(feedItem);
  list.append(...items);
  feedNext = page.next_before;
  $("feed-more").hidden = !feedNext;
  if (append && MOTION) gsap.from(items, { opacity: 0, y: 10, duration: 0.4, stagger: 0.03 });
  return () => gsap.from(items, { opacity: 0, y: 12, duration: 0.45, ease: "power2.out", stagger: 0.035 });
}

function renderSync(sync) {
  const names = { github: "GitHub", spotify: "Spotify plays", spotify_top: "Spotify top", strava: "Strava" };
  $("sync").replaceChildren(...Object.entries(sync).map(([name, s]) => {
    const btn = el("button", { class: "ghost small", type: "button", text: "Sync now" });
    const status = el("span", { text: s.last_sync ? `last ${relTime(s.last_sync)}` : "never run" });
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      status.textContent = "syncing…";
      try {
        const r = await api(`/sync/${name}`, { method: "POST" });
        status.textContent = r.status === "skipped" ? `skipped: ${r.reason}` : "done";
        if (r.status !== "skipped") await loadAll();
      } catch (e) {
        if (e instanceof Unauthorized) return showLogin(e.message);
        status.textContent = `failed: ${e.message}`;
      } finally {
        btn.disabled = false;
      }
    });
    return el("li", {}, el("b", { text: names[name] || name }), status, btn);
  }));
}

async function loadAll() {
  const res = await loadMany({
    today: api("/today?live=false"),
    overview: api("/school/overview"),
    upcoming: api("/school/upcoming?days=14"),
    wk: api("/workouts/stats?weeks=8"),
    music: api("/music/daily?days=14"),
    meetings: api("/clubs/upcoming?days=7"),
    spend: api("/spending/summary"),
    classes: api("/classes/today"),
    feed: api("/feed?limit=25"),
    sync: api("/sync"),
  });
  if (!res) return;
  const { data } = res;
  renderHeader(greeting(), data.today ? data.today.summary : "");

  const t = data.overview && data.overview.totals;
  const thisWeek = data.wk && data.wk.per_week.length ? data.wk.per_week[data.wk.per_week.length - 1].workouts : null;
  const s = data.spend;
  makeTiles($("tiles"), [
    { label: "Academics", color: "var(--academics)", href: "/academics", value: t ? t.due_this_week : null,
      format: (v) => `${Math.round(v)} due`, sub: t ? (t.overdue ? `${t.overdue} overdue` : "This week · all caught up") : "" },
    { label: "Health", color: "var(--health)", href: "/health", value: thisWeek, format: (v) => plural(v, "workout"),
      sub: data.wk && data.wk.current_streak_weeks ? `${data.wk.current_streak_weeks}-week streak` : "This week",
      trend: data.wk ? data.wk.per_week.map((w) => w.workouts) : null },
    { label: "Music", color: "var(--music)", href: "/music", value: data.today ? data.today.music.minutes : null, format: fmtMinutes,
      sub: data.today && data.today.music.top_artist ? `Mostly ${data.today.music.top_artist}` : "Today",
      trend: data.music ? data.music.map((d) => d.minutes) : null },
    { label: "Clubs", color: "var(--clubs)", href: "/clubs", value: data.meetings ? data.meetings.length : null,
      format: (v) => plural(v, "meeting"), sub: data.meetings && data.meetings[0]
        ? `Next: ${data.meetings[0].club}, ${new Date(data.meetings[0].starts_at).toLocaleDateString(undefined, { weekday: "short" })}` : "Next 7 days" },
    { label: "Spending", color: "var(--spending)", href: "/spending", value: s ? s.total : null, format: (v) => money.format(v),
      sub: s ? (s.budget_total ? `of ${money0.format(s.budget_total)} this month` : "This month") : "",
      meter: s && s.budget_total ? s.total / s.budget_total : null,
      meterColor: s && s.budget_total && s.total > s.budget_total ? "var(--critical)" : "var(--spending)" },
  ]);

  if (data.classes) reveal($("classes").closest(".card"), renderClasses(data.classes));
  if (data.upcoming) reveal($("due").closest(".card"), renderDue(data.upcoming), 0.1);
  if (data.feed) reveal($("feed").closest(".card"), renderFeed(data.feed, false));
  if (data.sync) renderSync(data.sync);
  finishRender();
  if (spotifyConnected) loadNowPlaying();
}

async function loadNowPlaying() {
  try {
    const r = await api("/music/now");
    spotifyConnected = true;
    renderNowPlaying(r.now_playing);
  } catch (e) {
    if (e instanceof Unauthorized) return showLogin(e.message);
    if (e.status === 409) spotifyConnected = false; // Spotify not connected yet
    renderNowPlaying(null);
  }
}

function setup() {
  wireRefresh(() => { spotifyConnected = true; loadAll(); });
  $("feed-more").addEventListener("click", async () => {
    if (!feedNext) return;
    try {
      renderFeed(await api(`/feed?limit=25&before=${encodeURIComponent(feedNext)}`), true);
    } catch (e) {
      if (e instanceof Unauthorized) return showLogin(e.message);
    }
  });
  setInterval(() => { if (hasKey() && spotifyConnected && !$("app").hidden && !document.hidden) loadNowPlaying(); }, 60_000);
  initPage(loadAll);
}

setup();
