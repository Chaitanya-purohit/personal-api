"use strict";

// Personal API dashboard. Everything shown comes from your own API, using the key
// saved in this browser. Text from the API is always inserted with textContent.

const KEY_STORE = "personal-api-key";
const SVG_NS = "http://www.w3.org/2000/svg";
const SOURCES = {
  github: { label: "GitHub", color: "var(--github)" },
  spotify: { label: "Music", color: "var(--music)" },
  workouts: { label: "Workout", color: "var(--workouts)" },
  classes: { label: "Class", color: "var(--classes)" },
};
const STATUS = {
  attended: { label: "Attended", tone: "good", icon: "✓" },
  upcoming: { label: "Upcoming", tone: "neutral", icon: "○" },
  skipped: { label: "Skipped", tone: "critical", icon: "✕" },
  late: { label: "Late", tone: "warning", icon: "◷" },
  cancelled: { label: "Cancelled", tone: "neutral", icon: "–" },
};
const REASONS = ["sick", "tired", "overslept", "studying", "work", "other"];

let apiKey = localStorage.getItem(KEY_STORE) || "";
let feedNext = null;
let lastData = null;
let spotifyConnected = true; // set false on "not connected" so we stop polling until the next full load

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "style") Object.assign(node.style, v);
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// --- API -------------------------------------------------------------------------

class Unauthorized extends Error {}

async function api(path, options = {}) {
  const headers = { "X-API-Key": apiKey };
  if (options.body) headers["Content-Type"] = "application/json";
  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) throw new Unauthorized("That API key didn't work.");
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body.detail) message = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch { /* not JSON */ }
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

// --- Formatting ------------------------------------------------------------------

const nf = new Intl.NumberFormat();

function fmtMinutes(min) {
  const m = Math.round(min || 0);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h}h ${r}m` : `${h}h`;
}

function plural(n, word, many = word + "s") {
  return `${nf.format(n)} ${n === 1 ? word : many}`;
}

function relTime(iso) {
  const then = new Date(iso);
  const sec = (Date.now() - then.getTime()) / 1000;
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  if (sec < 2 * 86400) return "yesterday";
  if (sec < 7 * 86400) return then.toLocaleDateString(undefined, { weekday: "long" });
  return then.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function shortDate(isoDate) {
  // "2026-12-07" -> "Dec 7" (date-only strings are parsed as local dates here)
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function hourLabel(h) {
  const suffix = h < 12 ? "a" : "p";
  const n = h % 12 === 0 ? 12 : h % 12;
  return `${n}${suffix}`;
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Up late";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

// --- Charts ----------------------------------------------------------------------

function niceStep(raw) {
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

function barPath(x, y, w, h, baseline) {
  // 4px rounded data-end at the top, square at the baseline.
  const r = Math.min(4, w / 2, h);
  return `M${x},${baseline} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${baseline} Z`;
}

function tableView(rows, headers) {
  return el("details", { class: "table" },
    el("summary", { text: "Show as table" }),
    el("table", {},
      el("thead", {}, el("tr", {}, headers.map((h) => el("th", { text: h })))),
      el("tbody", {}, rows.map((r) => el("tr", {}, r.map((c) => el("td", { text: c })))))));
}

/**
 * Column chart, one series. points: [{label, short, value}]
 * opts: {color, format(v), empty, xEvery}
 */
function columnChart(container, points, opts) {
  container.replaceChildren();
  const max = Math.max(0, ...points.map((p) => p.value));
  if (!points.length || max === 0) {
    container.append(el("p", { class: "empty", text: opts.empty }));
    return;
  }

  const W = Math.max(280, container.clientWidth || 560);
  const H = 180;
  const m = { top: 20, right: 6, bottom: 22, left: 34 };
  const plotW = W - m.left - m.right;
  const plotH = H - m.top - m.bottom;
  const step = niceStep(max / 3);
  const top = Math.ceil(max / step) * step;
  const y = (v) => m.top + plotH - (v / top) * plotH;
  const base = m.top + plotH;
  const slot = plotW / points.length;
  const barW = Math.max(2, Math.min(24, slot - 2));

  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.title });
  for (let t = step; t <= top + 1e-9; t += step) {
    root.append(svg("line", { class: "gridline", x1: m.left, x2: W - m.right, y1: y(t), y2: y(t) }));
  }
  for (let t = 0; t <= top + 1e-9; t += step) {
    const label = svg("text", { class: "tick", x: m.left - 6, y: y(t) + 4, "text-anchor": "end" });
    label.textContent = nf.format(t);
    root.append(label);
  }

  const tip = el("div", { class: "tooltip", hidden: true });
  const maxIndex = points.findIndex((p) => p.value === max);
  const every = opts.xEvery || Math.ceil(points.length / 6);

  points.forEach((p, i) => {
    const cx = m.left + slot * i + slot / 2;
    let bar = null;
    if (p.value > 0) {
      bar = svg("path", { class: "bar", d: barPath(cx - barW / 2, y(p.value), barW, base - y(p.value), base), fill: opts.color });
      root.append(bar);
    }
    if (i === maxIndex) {
      const v = svg("text", { class: "val", x: cx, y: y(p.value) - 6, "text-anchor": "middle" });
      v.textContent = opts.format(p.value);
      root.append(v);
    }
    if (i % every === 0 || i === points.length - 1) {
      if (i === points.length - 1 && i % every !== 0 && i % every < every / 2) return addHit();
      const x = svg("text", { class: "tick", x: cx, y: H - 6, "text-anchor": "middle" });
      x.textContent = p.short;
      root.append(x);
    }
    addHit();

    function addHit() {
      const hit = svg("rect", {
        class: "hit", x: m.left + slot * i, y: m.top, width: slot, height: plotH,
        tabindex: 0, "aria-label": `${p.label}: ${opts.format(p.value)}`,
      });
      const show = () => {
        if (bar) bar.classList.add("on");
        tip.replaceChildren(
          el("div", { class: "tv" }, el("span", { class: "tk", style: { background: opts.color } }), opts.format(p.value)),
          el("div", { class: "tl", text: p.label }));
        tip.hidden = false;
        const scale = container.clientWidth / W;
        tip.style.left = `${cx * scale}px`;
        tip.style.top = `${Math.max(0, y(p.value) * scale - 8)}px`;
      };
      const hide = () => { if (bar) bar.classList.remove("on"); tip.hidden = true; };
      hit.addEventListener("pointerenter", show);
      hit.addEventListener("pointerleave", hide);
      hit.addEventListener("focus", show);
      hit.addEventListener("blur", hide);
      root.append(hit);
    }
  });

  root.append(svg("line", { class: "baseline", x1: m.left, x2: W - m.right, y1: base, y2: base }));
  container.append(root, tip, tableView(points.map((p) => [p.label, opts.format(p.value)]), opts.headers));
}

/** Horizontal bars with the value at the tip. rows: [{label, value}] */
function hbarChart(container, rows, opts) {
  container.replaceChildren();
  if (!rows.length) {
    container.append(el("p", { class: "empty", text: opts.empty }));
    return;
  }
  const max = Math.max(...rows.map((r) => r.value));
  container.append(el("div", { class: "hbars", role: "list" }, rows.map((r) =>
    el("div", { class: "hbar", role: "listitem", "aria-label": `${r.label}: ${opts.format(r.value)}` },
      el("span", { class: "name", title: r.label, text: r.label }),
      el("span", { class: "track" },
        el("span", { class: "fill", style: { width: `calc(${(r.value / max) * 100}% - 40px)`, background: opts.color } }),
        el("span", { class: "num", text: opts.format(r.value) }))))));
}

// --- Rendering -------------------------------------------------------------------

function cardError(id, err) {
  $(id).replaceChildren(el("p", { class: "card-error", text: `Couldn't load: ${err.message}` }));
}

function renderHeader(today) {
  const d = new Date();
  $("date").textContent = d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  $("greeting").textContent = greeting();
  $("summary").textContent = today ? today.summary : "";
}

function renderNowPlaying(now) {
  const box = $("now-playing");
  if (!now || !now.track) {
    box.hidden = true;
    return;
  }
  const pct = now.duration_ms ? Math.min(100, (now.progress_ms / now.duration_ms) * 100) : 0;
  box.replaceChildren(
    now.image ? el("img", { src: now.image, alt: "", referrerpolicy: "no-referrer" }) : el("div", { class: "img" }),
    el("div", { class: "meta" },
      el("div", { class: "label" },
        el("span", { class: "dot", style: { background: "var(--music)" } }),
        now.is_playing ? "Now playing" : "Paused",
        now.device && now.device.name ? ` · ${now.device.name}` : ""),
      el("div", { class: "track", text: now.track }),
      el("div", { class: "artist", text: [now.artists, now.album].filter(Boolean).join(" · ") }),
      el("div", { class: "progress", "aria-hidden": "true" }, el("div", { style: { width: `${pct}%` } }))));
  box.hidden = false;
}

function tile(source, label, value, sub) {
  return el("div", { class: "tile" },
    el("div", { class: "t-label" }, el("span", { class: "dot", style: { background: SOURCES[source].color } }), label),
    el("div", { class: "t-value", text: value }),
    el("div", { class: "t-sub", text: sub }));
}

function renderTiles({ today, gh, wk, att }) {
  const tiles = [];
  tiles.push(tile("github", "Commits today",
    today ? nf.format(today.commits.count) : "–",
    gh ? (gh.current_streak_days ? `${gh.current_streak_days}-day streak` : "No streak yet") : ""));
  tiles.push(tile("spotify", "Music today",
    today ? fmtMinutes(today.music.minutes) : "–",
    today && today.music.top_artist ? `Mostly ${today.music.top_artist}` : "No plays yet"));
  const thisWeek = wk && wk.per_week.length ? wk.per_week[wk.per_week.length - 1].workouts : null;
  tiles.push(tile("workouts", "Workouts this week",
    thisWeek == null ? "–" : nf.format(thisWeek),
    wk ? (wk.current_streak_weeks ? `${wk.current_streak_weeks}-week streak` : "No streak yet") : ""));
  const rate = att && att.overall.attendance_rate;
  tiles.push(tile("classes", "Attendance",
    rate == null ? "–" : `${Math.round(rate * 100)}%`,
    att ? `${plural(att.overall.skipped, "skip")} this term` : ""));
  $("tiles").replaceChildren(...tiles);
}

function pill(status) {
  const s = STATUS[status] || { label: status, tone: "neutral", icon: "•" };
  return el("span", { class: `pill ${s.tone}` }, el("span", { class: "icon", "aria-hidden": "true", text: s.icon }), s.label);
}

function renderClasses(day) {
  const box = $("classes");
  if (day.holiday) {
    box.replaceChildren(el("p", { class: "empty", text: `No classes: ${day.holiday}.` }));
    return;
  }
  if (!day.classes.length) {
    box.replaceChildren(el("p", { class: "empty", text: "No classes today." }));
    return;
  }
  box.replaceChildren(...day.classes.map((c) => {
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
        select.focus();
      });
      actions.append(open);
      row.append(actions);
    }
    return row;
  }));
}

function renderAttendance(att) {
  const box = $("attendance");
  if (!att.courses.length) {
    box.replaceChildren(el("p", { class: "empty", text: "No courses yet. Add them with POST /classes/courses on the /docs page." }));
    return;
  }
  box.replaceChildren(...att.courses.map((c) => {
    const rate = c.attendance_rate;
    let tone = "good", note = "On track", icon = "✓";
    if (c.skips_left != null && c.skips_left <= 0) { tone = "critical"; note = "No skips left"; icon = "✕"; }
    else if ((c.skips_left != null && c.skips_left <= 1) || (rate != null && rate < 0.85)) { tone = "warning"; note = "Careful"; icon = "!"; }
    const left = c.skips_left == null ? "" : ` · ${plural(Math.max(0, c.skips_left), "skip")} left`;
    return el("div", { class: "course" },
      el("div", { class: "course-head" }, el("b", { text: c.code }), el("span", { text: c.name })),
      el("div", { class: `meter ${tone}`, role: "img", "aria-label": `${c.code} attendance ${rate == null ? "not started" : Math.round(rate * 100) + "%"}` },
        el("div", { style: { width: `${rate == null ? 0 : rate * 100}%` } })),
      el("div", { class: "course-foot" },
        el("span", { text: rate == null ? "Not started" : `${Math.round(rate * 100)}% · ${plural(c.skipped, "skip")}${left}` }),
        el("span", { class: `pill ${tone}` }, el("span", { class: "icon", "aria-hidden": "true", text: icon }), note)));
  }));
}

function renderCharts({ gh, music, wk, week }) {
  if (gh) columnChart($("chart-commits"), gh.per_day.map((d) => ({
    label: shortDate(d.date), short: shortDate(d.date), value: d.commits,
  })), { color: "var(--github)", format: (v) => plural(v, "commit"), empty: "No commits in the last 30 days.",
    title: "Commits per day, last 30 days", headers: ["Day", "Commits"], xEvery: 7 });

  if (music) columnChart($("chart-music"), music.map((d) => ({
    label: shortDate(d.date), short: shortDate(d.date), value: d.minutes,
  })), { color: "var(--music)", format: fmtMinutes, empty: "No listening yet. Connect Spotify to start.",
    title: "Minutes of music per day, last 14 days", headers: ["Day", "Listened"], xEvery: 4 });

  if (wk) columnChart($("chart-workouts"), wk.per_week.map((w) => ({
    label: `Week of ${shortDate(w.week_of)}`, short: shortDate(w.week_of), value: w.workouts,
  })), { color: "var(--workouts)", format: (v) => plural(v, "workout"), empty: "No workouts in the last 8 weeks.",
    title: "Workouts per week, last 8 weeks", headers: ["Week", "Workouts"], xEvery: 2 });

  if (week) {
    hbarChart($("chart-artists"), week.top_artists.slice(0, 6).map(([name, n]) => ({ label: name, value: n })),
      { color: "var(--music)", format: (v) => nf.format(v), empty: "No plays in the last 7 days." });
    columnChart($("chart-hours"), week.by_hour.map((h) => ({
      label: `${hourLabel(h.hour)}m`, short: hourLabel(h.hour), value: h.plays,
    })), { color: "var(--music)", format: (v) => plural(v, "play"), empty: "No plays in the last 7 days.",
      title: "Plays by hour of day, last 7 days", headers: ["Hour", "Plays"], xEvery: 6 });
  }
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
  list.append(...page.items.map(feedItem));
  feedNext = page.next_before;
  $("feed-more").hidden = !feedNext;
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
    gh: api("/github/stats?days=30"),
    music: api("/music/daily?days=14"),
    week: api("/music/stats"),
    wk: api("/workouts/stats?weeks=8"),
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
  renderHeader(data.today);
  renderTiles(data);
  data.classes ? renderClasses(data.classes) : cardError("classes", errors.classes);
  data.att ? renderAttendance(data.att) : cardError("attendance", errors.att);
  renderCharts(data);
  for (const [key, id] of [["gh", "chart-commits"], ["music", "chart-music"], ["wk", "chart-workouts"], ["week", "chart-artists"]]) {
    if (errors[key]) cardError(id, errors[key]);
  }
  data.feed ? renderFeed(data.feed, false) : cardError("feed", errors.feed);
  if (data.sync) renderSync(data.sync);

  const failed = Object.keys(errors);
  $("page-error").hidden = !failed.length;
  $("page-error").textContent = failed.length ? `Some parts didn't load (${failed.join(", ")}). Is the API running?` : "";

  loadNowPlaying();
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

// --- Login -----------------------------------------------------------------------

function showLogin(message = "") {
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = message;
  $("key").focus();
}

function showApp() {
  $("login").hidden = true;
  $("app").hidden = false;
}

function setup() {
  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    apiKey = $("key").value.trim();
    localStorage.setItem(KEY_STORE, apiKey);
    $("key").value = "";
    await loadAll();
  });
  $("lock").addEventListener("click", () => {
    localStorage.removeItem(KEY_STORE);
    apiKey = "";
    showLogin("Locked. Your key was removed from this browser.");
  });
  $("refresh").addEventListener("click", loadAll);
  $("feed-more").addEventListener("click", async () => {
    if (!feedNext) return;
    try {
      renderFeed(await api(`/feed?limit=25&before=${encodeURIComponent(feedNext)}`), true);
    } catch (e) {
      if (e instanceof Unauthorized) return showLogin(e.message);
    }
  });

  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (lastData) renderCharts(lastData); }, 150);
  });

  setInterval(() => { if (apiKey && spotifyConnected && !$("app").hidden && !document.hidden) loadNowPlaying(); }, 60_000);
  setInterval(() => { if (apiKey && !$("app").hidden && !document.hidden) loadAll(); }, 5 * 60_000);

  if (apiKey) loadAll();
  else showLogin();
}

document.addEventListener("DOMContentLoaded", setup);
