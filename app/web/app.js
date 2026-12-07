"use strict";

// Personal API dashboard. Everything shown comes from your own API, using the key
// saved in this browser. Text from the API is always inserted with textContent.
// Animations use GSAP (served from /static/vendor) and are skipped entirely when the
// viewer prefers reduced motion; the page is complete without them.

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
// Sequential ramp: one hue, stepped by opacity over the surface (works in light and dark).
const LEVELS = [0, 0.28, 0.52, 0.76, 1];

const MOTION = typeof window.gsap !== "undefined" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (MOTION && window.ScrollTrigger) gsap.registerPlugin(ScrollTrigger);

let apiKey = localStorage.getItem(KEY_STORE) || "";
let feedNext = null;
let lastData = null;
let firstLoad = true;
let spotifyConnected = true; // false after "not connected", so we stop polling until the next full load
let eqTween = null;
let uid = 0;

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

function svgText(cls, x, y, text, anchor = "middle") {
  const t = svg("text", { class: cls, x, y, "text-anchor": anchor });
  t.textContent = text;
  return t;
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
  return `${nf.format(Math.round(n))} ${Math.round(n) === 1 ? word : many}`;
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

function parseDay(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shortDate(isoDate) {
  return parseDay(isoDate).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function longDate(d) {
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function hourLabel(h) {
  const n = h % 12 === 0 ? 12 : h % 12;
  return `${n}${h < 12 ? "a" : "p"}`;
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Up late";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

// --- Motion helpers ----------------------------------------------------------------

/** Fade a card up when it scrolls into view (first load only), then run its chart animation. */
function reveal(node, animate, delay = 0) {
  if (!node) return;
  if (!MOTION || !firstLoad || !window.ScrollTrigger) return;
  gsap.set(node, { opacity: 0, y: 28 });
  ScrollTrigger.create({
    trigger: node,
    start: "top 92%",
    once: true,
    onEnter: () => {
      gsap.to(node, { opacity: 1, y: 0, duration: 0.8, delay, ease: "power3.out", clearProps: "opacity,transform" });
      if (animate) gsap.delayedCall(delay + 0.15, animate);
    },
  });
}

/** Count a number up from zero. */
function countUp(node, to, format) {
  if (!MOTION) return;
  const state = { v: 0 };
  gsap.to(state, {
    v: to,
    duration: 1.3,
    ease: "power2.out",
    onUpdate: () => { node.textContent = format(state.v); },
    onComplete: () => { node.textContent = format(to); },
  });
}

/** Draw an SVG path on, like a pen. */
function drawOn(path, duration = 1.4, delay = 0) {
  if (!MOTION) return;
  const len = path.getTotalLength();
  gsap.fromTo(path, { strokeDasharray: len, strokeDashoffset: len },
    { strokeDashoffset: 0, duration, delay, ease: "power2.inOut", clearProps: "strokeDasharray,strokeDashoffset" });
}

// --- Tooltip (one for the whole page, fixed so nothing clips it) -------------------

const tip = el("div", { class: "tooltip", role: "status", hidden: true });

function showTip(rect, value, label, color) {
  tip.replaceChildren(
    el("div", { class: "tv" }, el("span", { class: "tk", style: { background: color } }), value),
    el("div", { class: "tl", text: label }));
  tip.hidden = false;
  const x = Math.min(window.innerWidth - 8, Math.max(8, rect.left + rect.width / 2));
  tip.style.left = `${x}px`;
  tip.style.top = `${rect.top - 8}px`;
}

function hideTip() { tip.hidden = true; }

// --- Charts ----------------------------------------------------------------------

function niceStep(raw) {
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

function yScale(max, plotH, top, unit = 1) {
  const step = niceStep(max / unit / 3) * unit;
  const ceil = Math.ceil(max / step) * step;
  const ticks = [];
  for (let t = 0; t <= ceil + 1e-9; t += step) ticks.push(t);
  return { ticks, y: (v) => top + plotH - (v / ceil) * plotH };
}

function barPath(x, y, w, h, baseline) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${baseline} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${baseline} Z`;
}

/** Smooth line through points without overshooting (monotone cubic). */
function smoothPath(pts) {
  const n = pts.length;
  if (n < 2) return `M${pts[0].x},${pts[0].y}`;
  const dx = [], m = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1].x - pts[i].x);
    m.push((pts[i + 1].y - pts[i].y) / dx[i]);
  }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${pts[i].x + h},${pts[i].y + t[i] * h} ${pts[i + 1].x - h},${pts[i + 1].y - t[i + 1] * h} ${pts[i + 1].x},${pts[i + 1].y}`;
  }
  return d;
}

function tableView(rows, headers) {
  return el("details", { class: "table" },
    el("summary", { text: "Show as table" }),
    el("table", {},
      el("thead", {}, el("tr", {}, headers.map((h) => el("th", { text: h })))),
      el("tbody", {}, rows.map((r) => el("tr", {}, r.map((c) => el("td", { text: c })))))));
}

function emptyState(container, text) {
  container.replaceChildren(el("p", { class: "empty", text }));
  return null;
}

/** Legend for a sequential ramp: Less [] [] [] [] [] More */
function rampLegend(node, color) {
  node.replaceChildren(
    el("span", { text: "Less" }),
    ...LEVELS.map((o, i) => el("span", {
      class: "swatch",
      style: i === 0 ? { background: "var(--grid)" } : { background: color, opacity: String(o) },
    })),
    el("span", { text: "More" }));
}

/**
 * A grid of cells colored by value (heatmap / calendar).
 * cfg: rows, cols, get(r, c) -> {value, label} | null, rowLabel(r), colLabel(c), color, format,
 *      title, cellMax, order ("cols" draws column by column)
 */
function cellGrid(container, cfg) {
  container.replaceChildren();
  const W = Math.max(260, container.clientWidth || 600);
  const left = 32, top = 18, gap = 3;
  const cell = Math.max(8, Math.min(cfg.cellMax || 22, Math.floor((W - left) / cfg.cols) - gap));
  const pitch = cell + gap;
  const width = left + cfg.cols * pitch;
  const height = top + cfg.rows * pitch;
  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "img", "aria-label": cfg.title, class: "grid-svg" });

  let max = 0;
  const data = [];
  for (let r = 0; r < cfg.rows; r++) {
    data.push([]);
    for (let c = 0; c < cfg.cols; c++) {
      const d = cfg.get(r, c);
      data[r].push(d);
      if (d && d.value > max) max = d.value;
    }
  }
  const level = (v) => (v <= 0 || !max ? 0 : Math.min(4, Math.ceil((v / max) * 4)));

  for (let r = 0; r < cfg.rows; r++) {
    const label = cfg.rowLabel(r);
    if (label) root.append(svgText("tick", left - 6, top + r * pitch + cell * 0.75, label, "end"));
  }
  let lastLabelCol = -10;
  for (let c = 0; c < cfg.cols; c++) {
    const label = cfg.colLabel(c);
    if (label && c - lastLabelCol >= 3) {
      root.append(svgText("tick", left + c * pitch, 11, label, "start"));
      lastLabelCol = c;
    }
  }

  const cells = [];
  const order = [];
  if (cfg.order === "cols") {
    for (let c = 0; c < cfg.cols; c++) for (let r = 0; r < cfg.rows; r++) order.push([r, c]);
  } else {
    for (let r = 0; r < cfg.rows; r++) for (let c = 0; c < cfg.cols; c++) order.push([r, c]);
  }
  for (const [r, c] of order) {
    const d = data[r][c];
    if (!d) continue;
    const lv = level(d.value);
    const rect = svg("rect", {
      class: "cell", x: left + c * pitch, y: top + r * pitch, width: cell, height: cell, rx: Math.min(3, cell / 4),
    });
    if (lv === 0) rect.style.fill = "var(--grid)";
    else { rect.style.fill = cfg.color; rect.style.fillOpacity = String(LEVELS[lv]); }
    rect.addEventListener("pointerenter", () => { rect.classList.add("on"); showTip(rect.getBoundingClientRect(), cfg.format(d.value), d.label, cfg.color); });
    rect.addEventListener("pointerleave", () => { rect.classList.remove("on"); hideTip(); });
    root.append(rect);
    cells.push(rect);
  }
  container.append(el("div", { class: "scroll-x" }, root));
  return { cells, max };
}

/** Area + line chart over days, with a crosshair. points: [{label, short, value}] */
function areaChart(container, points, opts) {
  container.replaceChildren();
  const max = Math.max(0, ...points.map((p) => p.value));
  if (points.length < 2 || max === 0) return emptyState(container, opts.empty);

  const W = Math.max(280, container.clientWidth || 600);
  const H = 210;
  const m = { top: 22, right: 58, bottom: 24, left: 38 };
  const plotW = W - m.left - m.right;
  const plotH = H - m.top - m.bottom;
  const { ticks, y } = yScale(max, plotH, m.top, opts.unit && max >= 1.5 * opts.unit ? opts.unit : 1);
  const base = m.top + plotH;
  const x = (i) => m.left + (i / (points.length - 1)) * plotW;
  const pts = points.map((p, i) => ({ x: x(i), y: y(p.value) }));
  const id = `area-${++uid}`;

  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.title });
  const defs = svg("defs");
  const grad = svg("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 });
  const s1 = svg("stop", { offset: "0%" });
  s1.style.stopColor = opts.color; s1.style.stopOpacity = "0.28";
  const s2 = svg("stop", { offset: "100%" });
  s2.style.stopColor = opts.color; s2.style.stopOpacity = "0.02";
  grad.append(s1, s2);
  defs.append(grad);
  root.append(defs);

  for (const t of ticks) {
    if (t > 0) root.append(svg("line", { class: "gridline", x1: m.left, x2: W - m.right, y1: y(t), y2: y(t) }));
    root.append(svgText("tick", m.left - 6, y(t) + 4, opts.tick ? opts.tick(t) : nf.format(t), "end"));
  }
  const every = Math.ceil(points.length / 6);
  points.forEach((p, i) => {
    if (i % every === 0 && i < points.length - every / 2) root.append(svgText("tick", x(i), H - 6, p.short));
  });
  root.append(svgText("tick", x(points.length - 1), H - 6, points[points.length - 1].short));

  const line = smoothPath(pts);
  const area = svg("path", { d: `${line} L${pts[pts.length - 1].x},${base} L${pts[0].x},${base} Z`, fill: `url(#${id})` });
  const stroke = svg("path", { d: line, class: "line" });
  stroke.style.stroke = opts.color;
  root.append(area, svg("line", { class: "baseline", x1: m.left, x2: W - m.right, y1: base, y2: base }), stroke);

  const last = pts[pts.length - 1];
  const endDot = svg("circle", { cx: last.x, cy: last.y, r: 4, class: "dot-ring" });
  endDot.style.fill = opts.color;
  const endLabel = svgText("val", last.x + 9, last.y + 4, opts.format(points[points.length - 1].value), "start");
  root.append(endDot, endLabel);

  // Crosshair + tooltip
  const cross = svg("line", { class: "crosshair", y1: m.top, y2: base, visibility: "hidden" });
  const hoverDot = svg("circle", { r: 4, class: "dot-ring", visibility: "hidden" });
  hoverDot.style.fill = opts.color;
  const overlay = svg("rect", { class: "hit", x: m.left, y: m.top, width: plotW, height: plotH, tabindex: 0,
    "aria-label": `${opts.title}. Use the arrow keys to read each day.` });
  root.append(cross, hoverDot, overlay);

  let current = points.length - 1;
  const showAt = (i) => {
    current = Math.max(0, Math.min(points.length - 1, i));
    const p = pts[current];
    cross.setAttribute("x1", p.x); cross.setAttribute("x2", p.x); cross.setAttribute("visibility", "visible");
    hoverDot.setAttribute("cx", p.x); hoverDot.setAttribute("cy", p.y); hoverDot.setAttribute("visibility", "visible");
    showTip(hoverDot.getBoundingClientRect(), opts.format(points[current].value), points[current].label, opts.color);
  };
  const hide = () => { cross.setAttribute("visibility", "hidden"); hoverDot.setAttribute("visibility", "hidden"); hideTip(); };
  overlay.addEventListener("pointermove", (e) => {
    const box = root.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    showAt(Math.round(((px - m.left) / plotW) * (points.length - 1)));
  });
  overlay.addEventListener("pointerleave", hide);
  overlay.addEventListener("focus", () => showAt(current));
  overlay.addEventListener("blur", hide);
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { showAt(current - 1); e.preventDefault(); }
    if (e.key === "ArrowRight") { showAt(current + 1); e.preventDefault(); }
  });

  container.append(root, tableView(points.map((p) => [p.label, opts.format(p.value)]), opts.headers));
  return () => {
    drawOn(stroke, 1.6);
    gsap.from(area, { opacity: 0, duration: 1.2, delay: 0.5, ease: "power1.out" });
    gsap.from([endDot, endLabel], { opacity: 0, scale: 0, transformOrigin: "50% 50%", duration: 0.5, delay: 1.5, ease: "back.out(2)" });
  };
}

/** Column chart, one series. points: [{label, short, value}] */
function columnChart(container, points, opts) {
  container.replaceChildren();
  const max = Math.max(0, ...points.map((p) => p.value));
  if (!points.length || max === 0) return emptyState(container, opts.empty);

  const W = Math.max(260, container.clientWidth || 560);
  const H = 190;
  const m = { top: 22, right: 6, bottom: 24, left: 30 };
  const plotW = W - m.left - m.right;
  const plotH = H - m.top - m.bottom;
  const { ticks, y } = yScale(max, plotH, m.top);
  const base = m.top + plotH;
  const slot = plotW / points.length;
  const barW = Math.max(2, Math.min(24, slot - 2));

  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": opts.title });
  for (const t of ticks) {
    if (t > 0) root.append(svg("line", { class: "gridline", x1: m.left, x2: W - m.right, y1: y(t), y2: y(t) }));
    root.append(svgText("tick", m.left - 6, y(t) + 4, nf.format(t), "end"));
  }
  const bars = [];
  let maxLabel = null;
  const maxIndex = points.map((p) => p.value).lastIndexOf(max);
  const every = opts.xEvery || Math.ceil(points.length / 6);
  points.forEach((p, i) => {
    const cx = m.left + slot * i + slot / 2;
    let bar = null;
    if (p.value > 0) {
      bar = svg("path", { class: "bar", d: barPath(cx - barW / 2, y(p.value), barW, base - y(p.value), base) });
      bar.style.fill = opts.color;
      root.append(bar);
      bars.push(bar);
    }
    if (i === maxIndex) {
      const nearRight = cx > W - m.right - 40;
      maxLabel = svgText("val", nearRight ? cx + barW / 2 : cx, y(p.value) - 6, opts.format(p.value), nearRight ? "end" : "middle");
      root.append(maxLabel);
    }
    if (i % every === 0 || i === points.length - 1) root.append(svgText("tick", cx, H - 6, p.short));
    const hit = svg("rect", { class: "hit", x: m.left + slot * i, y: m.top, width: slot, height: plotH, tabindex: 0,
      "aria-label": `${p.label}: ${opts.format(p.value)}` });
    const show = () => {
      if (bar) bar.classList.add("on");
      showTip((bar || hit).getBoundingClientRect(), opts.format(p.value), p.label, opts.color);
    };
    const hide = () => { if (bar) bar.classList.remove("on"); hideTip(); };
    hit.addEventListener("pointerenter", show);
    hit.addEventListener("pointerleave", hide);
    hit.addEventListener("focus", show);
    hit.addEventListener("blur", hide);
    root.append(hit);
  });
  root.append(svg("line", { class: "baseline", x1: m.left, x2: W - m.right, y1: base, y2: base }));
  container.append(root, tableView(points.map((p) => [p.label, opts.format(p.value)]), opts.headers));
  return () => {
    gsap.from(bars, { scaleY: 0, transformOrigin: "50% 100%", duration: 0.7, ease: "back.out(1.6)", stagger: 0.05 });
    if (maxLabel) gsap.from(maxLabel, { opacity: 0, y: 6, duration: 0.4, delay: 0.5 + bars.length * 0.05 });
  };
}

/** Horizontal bars with the value at the tip. rows: [{label, value}] */
function hbarChart(container, rows, opts) {
  container.replaceChildren();
  if (!rows.length) return emptyState(container, opts.empty);
  const max = Math.max(...rows.map((r) => r.value));
  const fills = [], nums = [];
  container.append(el("div", { class: "hbars", role: "list" }, rows.map((r, i) => {
    const fill = el("span", { class: "fill", style: { width: `calc(${(r.value / max) * 100}% - 44px)`, background: opts.color } });
    const num = el("span", { class: "num", text: opts.format(r.value) });
    fills.push(fill);
    nums.push([num, r.value]);
    return el("div", { class: "hbar", role: "listitem", "aria-label": `${i + 1}. ${r.label}: ${opts.format(r.value)}` },
      el("span", { class: "rank", text: String(i + 1) }),
      el("span", { class: "name", title: r.label, text: r.label }),
      el("span", { class: "track" }, fill, num));
  })));
  return () => {
    gsap.from(fills, { width: 0, duration: 1, ease: "power3.out", stagger: 0.08 });
    nums.forEach(([n, v], i) => gsap.delayedCall(i * 0.08, () => countUp(n, v, opts.format)));
  };
}

/** Small trend line for a stat tile: gray line, current value as a colored dot. */
function sparkline(container, values, color) {
  container.replaceChildren();
  if (values.length < 2 || Math.max(...values) === 0) return null;
  const W = Math.max(80, container.clientWidth || 160);
  const H = 34;
  const max = Math.max(...values);
  const pts = values.map((v, i) => ({ x: 4 + (i / (values.length - 1)) * (W - 8), y: H - 5 - (v / max) * (H - 10) }));
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
  const line = svg("path", { d: smoothPath(pts), class: "spark-line" });
  const last = pts[pts.length - 1];
  const dot = svg("circle", { cx: last.x, cy: last.y, r: 4, class: "dot-ring" });
  dot.style.fill = color;
  root.append(line, dot);
  container.append(root);
  return () => {
    drawOn(line, 1.2, 0.2);
    gsap.from(dot, { scale: 0, transformOrigin: "50% 50%", duration: 0.4, delay: 1.2, ease: "back.out(3)" });
  };
}

// --- Rendering -------------------------------------------------------------------

function cardError(id, err) {
  $(id).replaceChildren(el("p", { class: "card-error", text: `Couldn't load: ${err.message}` }));
  return null;
}

function renderHeader(today) {
  $("date").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const text = greeting();
  const h1 = $("greeting");
  h1.setAttribute("aria-label", text);
  h1.replaceChildren(...[...text].map((ch) => el("span", { class: "ch", "aria-hidden": "true", text: ch === " " ? " " : ch })));
  $("summary").textContent = today ? today.summary : "";
  if (MOTION && firstLoad) {
    gsap.from(h1.children, { y: 26, opacity: 0, rotate: 6, duration: 0.7, ease: "back.out(2)", stagger: 0.03 });
    gsap.from(["#date", "#summary", ".top-actions"], { opacity: 0, y: 10, duration: 0.6, stagger: 0.1, delay: 0.25 });
  }
}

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

function pill(status) {
  const s = STATUS[status] || { label: status, tone: "neutral", icon: "•" };
  return el("span", { class: `pill ${s.tone}` }, el("span", { class: "icon", "aria-hidden": "true", text: s.icon }), s.label);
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
  renderHeader(data.today);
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
  firstLoad = false;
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

// --- Login -----------------------------------------------------------------------

function showLogin(message = "") {
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = message;
  $("key").focus();
  if (MOTION) gsap.from(".login-card", { opacity: 0, y: 20, scale: 0.98, duration: 0.6, ease: "power3.out", clearProps: "all" });
}

function showApp() {
  $("login").hidden = true;
  $("app").hidden = false;
}

function setup() {
  document.body.append(tip);
  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    apiKey = $("key").value.trim();
    localStorage.setItem(KEY_STORE, apiKey);
    $("key").value = "";
    firstLoad = true;
    await loadAll();
  });
  $("lock").addEventListener("click", () => {
    localStorage.removeItem(KEY_STORE);
    apiKey = "";
    showLogin("Locked. Your key was removed from this browser.");
  });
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
  window.addEventListener("scroll", hideTip, { passive: true });

  setInterval(() => { if (apiKey && spotifyConnected && !$("app").hidden && !document.hidden) loadNowPlaying(); }, 60_000);
  setInterval(() => { if (apiKey && !$("app").hidden && !document.hidden) loadAll(); }, 5 * 60_000);

  if (apiKey) loadAll();
  else showLogin();
}

document.addEventListener("DOMContentLoaded", setup);
