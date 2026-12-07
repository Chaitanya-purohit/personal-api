"use strict";

// Music: what's playing, listening over time, when you listen, and your top artists/tracks.

import {
  $, el, api, Unauthorized, MOTION, nf, plural, fmtMinutes, shortDate, longDate, parseDay, relTime, hourLabel,
  emptyState, areaChart, hbarChart, cellGrid, rampLegend, tableView, reveal, makeTiles, loadMany, finishRender,
  wireRefresh, initPage, renderHeader, cardError, renderNowPlaying, showLogin, hasKey,
} from "./common.js";

let lastData = null;
let recentNext = null;
let topState = { type: "artists", range: "week" };
let spotifyConnected = true;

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

function renderArea(daily) {
  return areaChart($("chart-music"), daily.map((d) => ({ label: longDate(parseDay(d.date)), short: shortDate(d.date), value: d.minutes })), {
    color: "var(--music)", format: fmtMinutes, unit: 60, tick: (t) => (t === 0 ? "0" : t % 60 === 0 ? `${t / 60}h` : `${t} min`),
    empty: "No listening yet. Connect Spotify to start.", title: "Minutes of music per day, last 30 days", headers: ["Day", "Listened"],
  });
}

function renderTracks(week) {
  const box = $("tracks");
  if (!week.top_tracks.length) return emptyState(box, "No plays in the last 7 days.");
  const rows = week.top_tracks.slice(0, 8).map((t, i) => el("li", { class: "track-row" },
    el("span", { class: "rank", text: String(i + 1) }),
    el("span", { class: "t-main" }, el("b", { text: t.track }), el("small", { text: t.artist })),
    el("span", { class: "muted", text: plural(t.plays, "play") })));
  box.replaceChildren(...rows);
  return () => gsap.from(rows, { opacity: 0, x: -12, duration: 0.4, stagger: 0.05 });
}

function renderTopControls() {
  const box = $("top-range");
  const seg = (key, value, label) => {
    const b = el("button", { type: "button", role: "tab", "aria-selected": String(topState[key] === value), text: label });
    b.addEventListener("click", () => { topState = { ...topState, [key]: value }; renderTopControls(); loadTop(true); });
    return b;
  };
  box.replaceChildren(
    el("span", { class: "seg-group" }, seg("type", "artists", "Artists"), seg("type", "tracks", "Tracks")),
    el("span", { class: "seg-group" }, seg("range", "week", "4 weeks"), seg("range", "6mo", "6 months"), seg("range", "year", "1 year")));
}

async function loadTop(animate) {
  const box = $("top");
  try {
    const r = await api(`/music/top?type=${topState.type}&range=${topState.range}&limit=12`);
    if (!r.items.length) return emptyState(box, "No Spotify top list yet. It's saved once a day after you connect Spotify.");
    const items = r.items.map((i) => {
      let badge = null;
      if (i.change === "new") badge = el("span", { class: "change new", text: "new" });
      else if (typeof i.change === "number" && i.change !== 0) {
        badge = el("span", { class: `change ${i.change > 0 ? "up" : "down"}`, text: `${i.change > 0 ? "▲" : "▼"} ${Math.abs(i.change)}` });
      }
      return el("li", { class: "top-item" },
        i.image ? el("img", { src: i.image, alt: "", referrerpolicy: "no-referrer", loading: "lazy" })
          : el("span", { class: "top-ph", "aria-hidden": "true", text: i.name.slice(0, 1) }),
        el("span", { class: "top-text" }, el("span", { class: "top-rank", text: `#${i.rank}` }), el("b", { text: i.name }),
          i.detail ? el("small", { text: i.detail }) : null),
        badge);
    });
    box.replaceChildren(...items);
    if (MOTION && animate) gsap.from(items, { opacity: 0, scale: 0.92, y: 10, duration: 0.45, stagger: 0.04, ease: "back.out(1.6)" });
  } catch (e) {
    if (e instanceof Unauthorized) return showLogin(e.message);
    cardError("top", e);
  }
}

function renderRecent(page, append) {
  const box = $("recent");
  if (!append) box.replaceChildren();
  if (!append && !page.items.length) return emptyState(box, "No plays saved yet.");
  const rows = page.items.map((p) => el("li", { class: "track-row" },
    el("span", { class: "dot", style: { background: "var(--music)" } }),
    el("span", { class: "t-main" }, el("b", { text: p.track }), el("small", { text: [p.artists, p.album].filter(Boolean).join(" · ") })),
    el("time", { datetime: p.played_at, class: "muted", text: relTime(p.played_at) })));
  box.append(...rows);
  recentNext = page.next_before;
  $("recent-more").hidden = !recentNext;
  if (append && MOTION) gsap.from(rows, { opacity: 0, y: 8, duration: 0.3, stagger: 0.02 });
  return () => gsap.from(rows, { opacity: 0, y: 10, duration: 0.4, stagger: 0.03 });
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

async function loadAll() {
  const res = await loadMany({
    today: api("/today?live=false"),
    daily: api("/music/daily?days=30"),
    week: api("/music/stats"),
    heat: api("/music/heatmap?days=28"),
    recent: api("/music/recent?limit=20"),
  });
  if (!res) return;
  const { data, errors } = res;
  lastData = data;
  const w = data.week;
  renderHeader("Music", w && w.plays ? `${plural(w.plays, "play")} and ${fmtMinutes(w.minutes)} this week${w.top_artists[0] ? ` · mostly ${w.top_artists[0][0]}` : ""}` : "Connect Spotify to start");

  makeTiles($("tiles"), [
    { label: "Today", color: "var(--music)", value: data.today ? data.today.music.minutes : null, format: fmtMinutes,
      sub: data.today ? plural(data.today.music.plays, "play") : "", trend: data.daily ? data.daily.slice(-14).map((d) => d.minutes) : null },
    { label: "This week", color: "var(--music)", value: w ? w.minutes : null, format: fmtMinutes, sub: w ? plural(w.plays, "play") : "" },
    { label: "New artists this week", color: "var(--music)", value: w ? w.new_artists.length : null, format: (v) => nf.format(Math.round(v)),
      sub: w && w.new_artists.length ? w.new_artists.slice(0, 2).join(", ") : "Nobody new yet" },
    { label: "Late-night plays", color: "var(--music)", value: w ? w.late_night_plays : null, format: (v) => nf.format(Math.round(v)),
      sub: "Midnight to 5am, this week" },
  ]);

  if (data.daily) reveal($("chart-music").closest(".card"), renderArea(data.daily)); else cardError("chart-music", errors.daily);
  if (data.heat) reveal($("chart-hours").closest(".card"), renderListeningHeatmap(data.heat)); else cardError("chart-hours", errors.heat);
  if (w) {
    reveal($("chart-artists").closest(".card"), hbarChart($("chart-artists"), w.top_artists.slice(0, 8).map(([name, n]) => ({ label: name, value: n })),
      { color: "var(--music)", format: (v) => nf.format(Math.round(v)), empty: "No plays in the last 7 days." }));
    reveal($("tracks").closest(".card"), renderTracks(w), 0.1);
  }
  renderTopControls();
  reveal($("top").closest(".card"), () => loadTop(true));
  if (!window.gsap || !MOTION) loadTop(false);
  if (data.recent) reveal($("recent").closest(".card"), renderRecent(data.recent, false)); else cardError("recent", errors.recent);
  finishRender();
  if (spotifyConnected) loadNowPlaying();
}

function setup() {
  wireRefresh(() => { spotifyConnected = true; loadAll(); });
  $("recent-more").addEventListener("click", async () => {
    if (!recentNext) return;
    try {
      renderRecent(await api(`/music/recent?limit=20&before=${encodeURIComponent(recentNext)}`), true);
    } catch (e) {
      if (e instanceof Unauthorized) return showLogin(e.message);
    }
  });
  let lastWidth = window.innerWidth, timer;
  window.addEventListener("resize", () => {
    if (window.innerWidth === lastWidth || !lastData) return;
    lastWidth = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (lastData.daily) renderArea(lastData.daily);
      if (lastData.heat) renderListeningHeatmap(lastData.heat);
    }, 150);
  });
  setInterval(() => { if (hasKey() && spotifyConnected && !$("app").hidden && !document.hidden) loadNowPlaying(); }, 60_000);
  initPage(loadAll);
}

setup();
