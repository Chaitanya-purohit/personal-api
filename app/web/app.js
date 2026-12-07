"use strict";

// Home dashboard ("My day"). Shared helpers, charts and login live in common.js.

import {
  $, el, api, Unauthorized, MOTION, state, SOURCES, REASONS, nf, fmtMinutes, plural, relTime, parseDay, dayKey,
  shortDate, longDate, hourLabel, greeting, reveal, countUp, emptyState, rampLegend, cellGrid, areaChart,
  columnChart, hbarChart, sparkline, tableView, cardError, pill, showLogin, showApp, initPage, renderHeader, hasKey,
} from "./common.js";

let feedNext = null;
let lastData = null;
let spotifyConnected = true; // false after "not connected", so we stop polling until the next full load
let eqTween = null;

// --- Rendering -------------------------------------------------------------------

function renderNowPlaying(now) {
  const box = $("now-playing");
  if (eqTween) { eqTween.kill(); eqTween = null; }
  if (!now || !now.track) {
    box.hidden = true;
    return;
  }
  const pct = now.duration_ms ? Math.min(100, (now.progress_ms / now.duration_ms) * 100) : 0;
  const bars = [0, 1, 2, 3].map(() => el("i"));
  const fill = el("div", { style: { width: `${pct}%` } });
  const wasHidden = box.hidden;
  box.replaceChildren(
    now.image ? el("img", { src: now.image, alt: "", referrerpolicy: "no-referrer" }) : el("div", { class: "img" }),
    el("div", { class: "meta" },
      el("div", { class: "label" },
        el("span", { class: `eq${now.is_playing ? " playing" : ""}`, "aria-hidden": "true" }, bars),
        now.is_playing ? "Now playing" : "Paused",
        now.device && now.device.name ? ` · ${now.device.name}` : ""),
      el("div", { class: "track", text: now.track }),
      el("div", { class: "artist", text: [now.artists, now.album].filter(Boolean).join(" · ") }),
      el("div", { class: "progress", "aria-hidden": "true" }, fill)));
  box.hidden = false;
  if (!MOTION) return;
  if (wasHidden) gsap.from(box, { opacity: 0, y: -12, duration: 0.6, ease: "power3.out", clearProps: "opacity,transform" });
  gsap.from(fill, { width: 0, duration: 1, ease: "power2.out" });
  if (now.is_playing) {
    eqTween = gsap.to(bars, {
      scaleY: () => gsap.utils.random(0.25, 1),
      transformOrigin: "50% 100%",
      duration: 0.32,
      ease: "sine.inOut",
      repeat: -1,
      yoyo: true,
      repeatRefresh: true,
      stagger: 0.07,
    });
  }
}

function renderTiles({ today, gh, music, wk, att }) {
  const defs = [];
  defs.push({
    source: "github", label: "Commits today", value: today ? today.commits.count : null, format: (v) => nf.format(Math.round(v)),
    sub: gh ? (gh.current_streak_days ? `${gh.current_streak_days}-day streak` : "No streak yet") : "",
    trend: gh ? gh.per_day.slice(-14).map((d) => d.commits) : [],
  });
  defs.push({
    source: "spotify", label: "Music today", value: today ? today.music.minutes : null, format: fmtMinutes,
    sub: today && today.music.top_artist ? `Mostly ${today.music.top_artist}` : "No plays yet",
    trend: music ? music.slice(-14).map((d) => d.minutes) : [],
  });
  const thisWeek = wk && wk.per_week.length ? wk.per_week[wk.per_week.length - 1].workouts : null;
  defs.push({
    source: "workouts", label: "Workouts this week", value: thisWeek, format: (v) => nf.format(Math.round(v)),
    sub: wk ? (wk.current_streak_weeks ? `${wk.current_streak_weeks}-week streak` : "No streak yet") : "",
    trend: wk ? wk.per_week.map((w) => w.workouts) : [],
  });
  const rate = att && att.overall.attendance_rate;
  defs.push({
    source: "classes", label: "Attendance", value: rate == null ? null : rate * 100, format: (v) => `${Math.round(v)}%`,
    sub: att ? `${plural(att.overall.skipped, "skip")} this term` : "",
    trend: [],
    meter: rate,
  });

  const tiles = defs.map((d) => {
    const value = el("div", { class: "t-value", text: d.value == null ? "–" : d.format(d.value) });
    const spark = el("div", { class: "spark" });
    const node = el("div", { class: "tile" },
      el("div", { class: "t-label" }, el("span", { class: "dot", style: { background: SOURCES[d.source].color } }), d.label),
      value,
      el("div", { class: "t-sub", text: d.sub }),
      spark);
    return { node, value, spark, d };
  });
  $("tiles").replaceChildren(...tiles.map((t) => t.node));
  tiles.forEach((t, i) => {
    let animSpark = sparkline(t.spark, t.d.trend, SOURCES[t.d.source].color);
    if (t.d.meter != null) {
      const fill = el("div", { style: { width: `${t.d.meter * 100}%`, background: SOURCES[t.d.source].color } });
      t.spark.replaceChildren(el("div", { class: "mini-meter", "aria-hidden": "true" }, fill));
      animSpark = () => gsap.from(fill, { width: 0, duration: 1.3, ease: "power2.out" });
    }
    reveal(t.node, () => {
      if (t.d.value != null) countUp(t.value, t.d.value, t.d.format);
      if (animSpark) animSpark();
    }, i * 0.08);
  });
}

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

function renderAttendance(att) {
  const box = $("attendance");
  if (!att.courses.length) return emptyState(box, "No courses yet. Add them with POST /classes/courses on the /docs page.");
  const fills = [];
  box.replaceChildren(...att.courses.map((c) => {
    const rate = c.attendance_rate;
    let tone = "good", note = "On track", icon = "✓";
    if (c.skips_left != null && c.skips_left <= 0) { tone = "critical"; note = "No skips left"; icon = "✕"; }
    else if ((c.skips_left != null && c.skips_left <= 1) || (rate != null && rate < 0.85)) { tone = "warning"; note = "Careful"; icon = "!"; }
    const left = c.skips_left == null ? "" : ` · ${plural(Math.max(0, c.skips_left), "skip")} left`;
    const fill = el("div", { style: { width: `${rate == null ? 0 : rate * 100}%` } });
    fills.push(fill);
    return el("div", { class: "course" },
      el("div", { class: "course-head" }, el("b", { text: c.code }), el("span", { text: c.name })),
      el("div", { class: `meter ${tone}`, role: "img", "aria-label": `${c.code} attendance ${rate == null ? "not started" : Math.round(rate * 100) + "%"}` }, fill),
      el("div", { class: "course-foot" },
        el("span", { text: rate == null ? "Not started" : `${Math.round(rate * 100)}% · ${plural(c.skipped, "skip")}${left}` }),
        el("span", { class: `pill ${tone}` }, el("span", { class: "icon", "aria-hidden": "true", text: icon }), note)));
  }));
  return () => gsap.from(fills, { width: 0, duration: 1.2, ease: "power3.out", stagger: 0.12 });
}

function renderCommitCalendar(gh) {
  const box = $("chart-commits");
  const byDay = new Map(gh.per_day.map((d) => [d.date, d.commits]));
  const first = parseDay(gh.per_day[0].date);
  const end = parseDay(gh.per_day[gh.per_day.length - 1].date);
  const W = box.clientWidth || 600;
  const weeks = Math.max(8, Math.min(26, Math.floor((W - 32) / 17)));
  const endMonday = new Date(end);
  endMonday.setDate(end.getDate() - ((end.getDay() + 6) % 7));
  const start = new Date(endMonday);
  start.setDate(endMonday.getDate() - (weeks - 1) * 7);
  const dateAt = (r, c) => { const d = new Date(start); d.setDate(start.getDate() + c * 7 + r); return d; };

  let total = 0;
  const grid = cellGrid(box, {
    rows: 7,
    cols: weeks,
    order: "cols",
    cellMax: 15,
    color: "var(--github)",
    title: `Commits per day, last ${weeks} weeks`,
    format: (v) => plural(v, "commit"),
    rowLabel: (r) => ["Mon", null, "Wed", null, "Fri", null, null][r],
    colLabel: (c) => {
      const d = dateAt(0, c);
      const prev = dateAt(0, c - 1);
      return c === 0 || d.getMonth() !== prev.getMonth() ? d.toLocaleDateString(undefined, { month: "short" }) : null;
    },
    get: (r, c) => {
      const d = dateAt(r, c);
      if (d > end || d < first) return null;
      const v = byDay.get(dayKey(d)) || 0;
      total += v;
      return { value: v, label: longDate(d) };
    },
  });
  if (!total) {
    $("commits-legend").replaceChildren();
    return emptyState(box, "No commits in the last few months.");
  }
  rampLegend($("commits-legend"), "var(--github)");
  $("commits-sub").textContent = `${plural(total, "commit")} in the last ${weeks} weeks · ${gh.current_streak_days}-day streak`;
  const active = gh.per_day.filter((d) => d.commits > 0).reverse().slice(0, 60);
  box.append(tableView(active.map((d) => [shortDate(d.date), plural(d.commits, "commit")]), ["Day", "Commits"]));
  return () => gsap.from(grid.cells, {
    scale: 0, opacity: 0, transformOrigin: "50% 50%", duration: 0.45, ease: "back.out(2.5)",
    stagger: { each: 0.0045 },
  });
}

function renderListeningHeatmap(heat) {
  const box = $("chart-hours");
  if (!heat.max) {
    $("hours-legend").replaceChildren();
    return emptyState(box, "No plays in the last 4 weeks. Connect Spotify to start.");
  }
  const grid = cellGrid(box, {
    rows: 7,
    cols: 24,
    cellMax: 26,
    color: "var(--music)",
    title: "Plays by weekday and hour, last 4 weeks",
    format: (v) => plural(v, "play"),
    rowLabel: (r) => heat.weekdays[r],
    colLabel: (c) => (c % 3 === 0 ? hourLabel(c) : null),
    get: (r, c) => ({ value: heat.plays[r][c], label: `${heat.weekdays[r]} ${hourLabel(c)}m–${hourLabel((c + 1) % 24)}m` }),
  });
  rampLegend($("hours-legend"), "var(--music)");
  const rows = [];
  heat.plays.forEach((row, r) => row.forEach((v, c) => { if (v) rows.push([`${heat.weekdays[r]} ${hourLabel(c)}m`, plural(v, "play")]); }));
  box.append(tableView(rows, ["When", "Plays"]));
  return () => gsap.from(grid.cells, {
    scale: 0.2, opacity: 0, transformOrigin: "50% 50%", duration: 0.5, ease: "power3.out",
    stagger: { grid: [7, 24], from: "center", amount: 0.9 },
  });
}

function renderCharts(data, animate) {
  const anims = [];
  const card = (id) => $(id).closest(".card");
  if (data.gh) anims.push([card("chart-commits"), renderCommitCalendar(data.gh)]);
  if (data.music) anims.push([card("chart-music"), areaChart($("chart-music"), data.music.map((d) => ({
    label: longDate(parseDay(d.date)), short: shortDate(d.date), value: d.minutes,
  })), {
    color: "var(--music)", format: fmtMinutes, unit: 60,
    tick: (t) => (t === 0 ? "0" : t % 60 === 0 ? `${t / 60}h` : `${t} min`),
    empty: "No listening yet. Connect Spotify to start.", title: "Minutes of music per day, last 30 days", headers: ["Day", "Listened"],
  })]);
  if (data.heat) anims.push([card("chart-hours"), renderListeningHeatmap(data.heat)]);
  if (data.week) anims.push([card("chart-artists"), hbarChart($("chart-artists"),
    data.week.top_artists.slice(0, 6).map(([name, n]) => ({ label: name, value: n })),
    { color: "var(--music)", format: (v) => nf.format(Math.round(v)), empty: "No plays in the last 7 days." })]);
  if (data.wk) anims.push([card("chart-workouts"), columnChart($("chart-workouts"), data.wk.per_week.map((w) => ({
    label: `Week of ${shortDate(w.week_of)}`, short: shortDate(w.week_of), value: w.workouts,
  })), {
    color: "var(--workouts)", format: (v) => plural(v, "workout"), empty: "No workouts in the last 12 weeks.",
    title: "Workouts per week, last 12 weeks", headers: ["Week", "Workouts"], xEvery: 3,
  })]);
  if (animate) for (const [node, fn] of anims) reveal(node, fn);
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

// --- Loading ---------------------------------------------------------------------

async function loadAll() {
  document.body.classList.add("loading");
  const calls = {
    today: api("/today?live=false"),
    gh: api("/github/stats?days=182"),
    music: api("/music/daily?days=30"),
    week: api("/music/stats"),
    heat: api("/music/heatmap?days=28"),
    wk: api("/workouts/stats?weeks=12"),
    att: api("/classes/attendance"),
    classes: api("/classes/today"),
    feed: api("/feed?limit=25"),
    sync: api("/sync"),
  };
  const keys = Object.keys(calls);
  const settled = await Promise.allSettled(Object.values(calls));
  document.body.classList.remove("loading");

  const data = {};
  const errors = {};
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") data[keys[i]] = r.value;
    else errors[keys[i]] = r.reason;
  });
  const unauthorized = Object.values(errors).find((e) => e instanceof Unauthorized);
  if (unauthorized) return showLogin(unauthorized.message);
  const unavailable = Object.values(errors).find((e) => e.status === 503);
  if (unavailable) return showLogin(unavailable.message);

  lastData = data;
  showApp();
  renderHeader(greeting(), data.today ? data.today.summary : "");
  renderTiles(data);

  const classesAnim = data.classes ? renderClasses(data.classes) : cardError("classes", errors.classes);
  reveal($("classes").closest(".card"), classesAnim);
  const attAnim = data.att ? renderAttendance(data.att) : cardError("attendance", errors.att);
  reveal($("attendance").closest(".card"), attAnim, 0.1);

  renderCharts(data, true);
  for (const [key, id] of [["gh", "chart-commits"], ["music", "chart-music"], ["heat", "chart-hours"], ["wk", "chart-workouts"], ["week", "chart-artists"]]) {
    if (errors[key]) cardError(id, errors[key]);
  }
  const feedAnim = data.feed ? renderFeed(data.feed, false) : cardError("feed", errors.feed);
  reveal($("feed").closest(".card"), feedAnim);
  if (data.sync) renderSync(data.sync);

  const failed = Object.keys(errors);
  $("page-error").hidden = !failed.length;
  $("page-error").textContent = failed.length ? `Some parts didn't load (${failed.join(", ")}). Is the API running?` : "";

  if (MOTION && window.ScrollTrigger) ScrollTrigger.refresh();
  state.firstLoad = false;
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

// --- Page setup --------------------------------------------------------------------

function setup() {
  $("refresh").addEventListener("click", () => {
    if (MOTION) gsap.fromTo("#refresh", { rotate: 0 }, { rotate: 360, duration: 0.6, ease: "power2.inOut", clearProps: "transform" });
    spotifyConnected = true;
    loadAll();
  });
  $("feed-more").addEventListener("click", async () => {
    if (!feedNext) return;
    try {
      renderFeed(await api(`/feed?limit=25&before=${encodeURIComponent(feedNext)}`), true);
    } catch (e) {
      if (e instanceof Unauthorized) return showLogin(e.message);
    }
  });

  let resizeTimer;
  let lastWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    if (window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (lastData) renderCharts(lastData, false); }, 150);
  });
  setInterval(() => { if (hasKey() && spotifyConnected && !$("app").hidden && !document.hidden) loadNowPlaying(); }, 60_000);
  initPage(loadAll);
}

setup();
