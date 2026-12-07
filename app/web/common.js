"use strict";

// Shared by every dashboard page: API calls, formatting, charts, motion and login.
// Text from the API is always inserted with textContent. Animations use GSAP
// (served from /static/vendor) and are skipped when the viewer prefers reduced motion.

export const KEY_STORE = "personal-api-key";
export const SVG_NS = "http://www.w3.org/2000/svg";
export const SOURCES = {
  github: { label: "GitHub", color: "var(--github)" },
  spotify: { label: "Music", color: "var(--music)" },
  workouts: { label: "Workout", color: "var(--workouts)" },
  classes: { label: "Class", color: "var(--classes)" },
  school: { label: "School", color: "var(--school)" },
};
export const REASONS = ["sick", "tired", "overslept", "studying", "work", "other"];
// Sequential ramp: one hue, stepped by opacity over the surface (works in light and dark).
export const LEVELS = [0, 0.28, 0.52, 0.76, 1];

export const MOTION = typeof window.gsap !== "undefined" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (MOTION && window.ScrollTrigger) gsap.registerPlugin(ScrollTrigger);

let apiKey = localStorage.getItem(KEY_STORE) || "";
let uid = 0;
/** Page-wide flags. firstLoad: play entrance animations (only on the first render). */
export const state = { firstLoad: true };

export const $ = (id) => document.getElementById(id);

export function el(tag, attrs = {}, ...children) {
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

export function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

export function svgText(cls, x, y, text, anchor = "middle") {
  const t = svg("text", { class: cls, x, y, "text-anchor": anchor });
  t.textContent = text;
  return t;
}

// --- API -------------------------------------------------------------------------

export class Unauthorized extends Error {}

export async function api(path, options = {}) {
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

export const nf = new Intl.NumberFormat();

export function fmtMinutes(min) {
  const m = Math.round(min || 0);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h}h ${r}m` : `${h}h`;
}

export function plural(n, word, many = word + "s") {
  return `${nf.format(Math.round(n))} ${Math.round(n) === 1 ? word : many}`;
}

export function relTime(iso) {
  const then = new Date(iso);
  const sec = (Date.now() - then.getTime()) / 1000;
  if (sec < 60) return "just now";
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} h ago`;
  if (sec < 2 * 86400) return "yesterday";
  if (sec < 7 * 86400) return then.toLocaleDateString(undefined, { weekday: "long" });
  return then.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function parseDay(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function dayKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function shortDate(isoDate) {
  return parseDay(isoDate).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function longDate(d) {
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export function hourLabel(h) {
  const n = h % 12 === 0 ? 12 : h % 12;
  return `${n}${h < 12 ? "a" : "p"}`;
}

export function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Up late";
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

// --- Motion helpers ----------------------------------------------------------------

/** Fade a card up when it scrolls into view (first load only), then run its chart animation. */
export function reveal(node, animate, delay = 0) {
  if (!node) return;
  if (!MOTION || !state.firstLoad || !window.ScrollTrigger) return;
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
export function countUp(node, to, format) {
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
export function drawOn(path, duration = 1.4, delay = 0) {
  if (!MOTION) return;
  const len = path.getTotalLength();
  gsap.fromTo(path, { strokeDasharray: len, strokeDashoffset: len },
    { strokeDashoffset: 0, duration, delay, ease: "power2.inOut", clearProps: "strokeDasharray,strokeDashoffset" });
}

// --- Tooltip (one for the whole page, fixed so nothing clips it) -------------------

const tip = el("div", { class: "tooltip", role: "status", hidden: true });

export function showTip(rect, value, label, color) {
  tip.replaceChildren(
    el("div", { class: "tv" }, el("span", { class: "tk", style: { background: color } }), value),
    el("div", { class: "tl", text: label }));
  tip.hidden = false;
  const x = Math.min(window.innerWidth - 8, Math.max(8, rect.left + rect.width / 2));
  tip.style.left = `${x}px`;
  tip.style.top = `${rect.top - 8}px`;
}

export function hideTip() { tip.hidden = true; }

// --- Charts ----------------------------------------------------------------------

export function niceStep(raw) {
  const pow = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * pow >= raw) return m * pow;
  return 10 * pow;
}

export function yScale(max, plotH, top, unit = 1) {
  const step = niceStep(max / unit / 3) * unit;
  const ceil = Math.ceil(max / step) * step;
  const ticks = [];
  for (let t = 0; t <= ceil + 1e-9; t += step) ticks.push(t);
  return { ticks, y: (v) => top + plotH - (v / ceil) * plotH };
}

export function barPath(x, y, w, h, baseline) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${baseline} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${baseline} Z`;
}

/** Smooth line through points without overshooting (monotone cubic). */
export function smoothPath(pts) {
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

export function tableView(rows, headers) {
  return el("details", { class: "table" },
    el("summary", { text: "Show as table" }),
    el("table", {},
      el("thead", {}, el("tr", {}, headers.map((h) => el("th", { text: h })))),
      el("tbody", {}, rows.map((r) => el("tr", {}, r.map((c) => el("td", { text: c })))))));
}

export function emptyState(container, text) {
  container.replaceChildren(el("p", { class: "empty", text }));
  return null;
}

/** Legend for a sequential ramp: Less [] [] [] [] [] More */
export function rampLegend(node, color) {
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
export function cellGrid(container, cfg) {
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
export function areaChart(container, points, opts) {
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
export function columnChart(container, points, opts) {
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
    const lastFar = i === points.length - 1 && i % every >= every / 2;
    if (i % every === 0 || lastFar) root.append(svgText("tick", cx, H - 6, p.short));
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
export function hbarChart(container, rows, opts) {
  container.replaceChildren();
  if (!rows.length) return emptyState(container, opts.empty);
  const max = Math.max(...rows.map((r) => r.value));
  const fills = [], nums = [];
  container.append(el("div", { class: "hbars", role: "list" }, rows.map((r, i) => {
    const fill = el("span", { class: "fill", style: { width: `calc(${(r.value / max) * 100}% - 72px)`, background: opts.color } });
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
export function sparkline(container, values, color) {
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


// --- Shared pieces ---------------------------------------------------------------

export function cardError(id, err) {
  $(id).replaceChildren(el("p", { class: "card-error", text: `Couldn't load: ${err.message}` }));
  return null;
}

export const STATUS = {
  attended: { label: "Attended", tone: "good", icon: "✓" },
  upcoming: { label: "Upcoming", tone: "neutral", icon: "○" },
  skipped: { label: "Skipped", tone: "critical", icon: "✕" },
  late: { label: "Late", tone: "warning", icon: "◷" },
  cancelled: { label: "Cancelled", tone: "neutral", icon: "–" },
  due: { label: "Due", tone: "neutral", icon: "○" },
  overdue: { label: "Overdue", tone: "critical", icon: "✕" },
  submitted: { label: "Submitted", tone: "good", icon: "✓" },
  done: { label: "Done", tone: "neutral", icon: "✓" },
  active: { label: "Active", tone: "good", icon: "●" },
  paused: { label: "Paused", tone: "warning", icon: "❚❚" },
};

/** Status pill: always icon + label, never color alone. */
export function pill(status, labelOverride, toneOverride) {
  const s = STATUS[status] || { label: status, tone: "neutral", icon: "•" };
  return el("span", { class: `pill ${toneOverride || s.tone}` },
    el("span", { class: "icon", "aria-hidden": "true", text: s.icon }), labelOverride || s.label);
}

// --- Login -----------------------------------------------------------------------

export function hasKey() { return Boolean(apiKey); }

export function showLogin(message = "") {
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = message;
  $("key").focus();
  if (MOTION) gsap.from(".login-card", { opacity: 0, y: 20, scale: 0.98, duration: 0.6, ease: "power3.out", clearProps: "all" });
}

export function showApp() {
  $("login").hidden = true;
  $("app").hidden = false;
}

/** Wire up the login form and Lock button, then call load() if a key is saved. */
export function initPage(load) {
  document.body.append(tip);
  renderNav();
  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    apiKey = $("key").value.trim();
    localStorage.setItem(KEY_STORE, apiKey);
    $("key").value = "";
    state.firstLoad = true;
    await load();
  });
  $("lock").addEventListener("click", () => {
    localStorage.removeItem(KEY_STORE);
    apiKey = "";
    showLogin("Locked. Your key was removed from this browser.");
  });
  window.addEventListener("scroll", hideTip, { passive: true });
  setInterval(() => { if (apiKey && !$("app").hidden && !document.hidden) load(); }, 5 * 60_000);
  if (apiKey) load();
  else showLogin();
}

/** Page header: date, a greeting whose letters bounce in, and a summary line. */
export function renderHeader(title, summary) {
  $("date").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const h1 = $("greeting");
  h1.setAttribute("aria-label", title);
  h1.replaceChildren(...[...title].map((ch) => el("span", { class: "ch", "aria-hidden": "true", text: ch === " " ? "\u00a0" : ch })));
  $("summary").textContent = summary || "";
  if (MOTION && state.firstLoad) {
    gsap.from(h1.children, { y: 26, opacity: 0, rotate: 6, duration: 0.7, ease: "back.out(2)", stagger: 0.03 });
    gsap.from(["#date", "#summary", ".top-actions"], { opacity: 0, y: 10, duration: 0.6, stagger: 0.1, delay: 0.25 });
  }
}

// --- Navigation: a segmented control whose highlight glides between pages ------------

export const PAGES = [
  ["/", "Home"], ["/academics", "Academics"], ["/health", "Health"], ["/music", "Music"],
  ["/clubs", "Clubs"], ["/spending", "Spending"],
];

export function renderNav() {
  const nav = $("nav");
  if (!nav) return;
  const here = location.pathname.replace(/\/$/, "") || "/";
  const glider = el("span", { class: "glider", "aria-hidden": "true" });
  const links = PAGES.map(([href, label]) => el("a", { href, "aria-current": href === here ? "page" : null, text: label }));
  nav.replaceChildren(glider, ...links);
  const active = links.find((a) => a.getAttribute("aria-current")) || links[0];
  const moveTo = (a, animate) => {
    const props = { x: a.offsetLeft, width: a.offsetWidth };
    if (MOTION && animate) gsap.to(glider, { ...props, duration: 0.35, ease: "power3.out" });
    else if (window.gsap) gsap.set(glider, props);
    else Object.assign(glider.style, { transform: `translateX(${props.x}px)`, width: `${props.width}px` });
  };
  // Measure once the nav is actually visible (it's hidden until the API key is checked), and on resize.
  new ResizeObserver(() => { if (nav.offsetWidth) moveTo(active, false); }).observe(nav);
  for (const a of links) {
    a.addEventListener("pointerenter", () => moveTo(a, true));
    a.addEventListener("focus", () => moveTo(a, true));
    a.addEventListener("click", (e) => {
      if (a === active || !MOTION || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      moveTo(a, true);
      gsap.to("main > :not(nav)", { opacity: 0, y: 8, duration: 0.18, ease: "power1.in", onComplete: () => { location.href = a.href; } });
    });
  }
  nav.addEventListener("pointerleave", () => moveTo(active, true));
}

// --- Stat tiles (shared by every page) ------------------------------------------------

/**
 * defs: [{label, color, value (number|null), format, text (instead of value), sub, trend: [numbers],
 *         meter (0..1), href, tone}]
 */
export function makeTiles(container, defs) {
  const tiles = defs.map((d) => {
    const value = el("div", { class: "t-value", text: d.text != null ? d.text : d.value == null ? "–" : d.format(d.value) });
    const spark = el("div", { class: "spark" });
    const node = el(d.href ? "a" : "div", { class: `tile${d.tone ? ` tone-${d.tone}` : ""}${d.href ? " link" : ""}`, href: d.href || null },
      el("div", { class: "t-label" }, el("span", { class: "dot", style: { background: d.color } }), d.label,
        d.href ? el("span", { class: "chev", "aria-hidden": "true", text: "›" }) : null),
      value,
      el("div", { class: "t-sub", text: d.sub || "" }),
      d.trend || d.meter != null ? spark : null);
    return { node, value, spark, d };
  });
  container.replaceChildren(...tiles.map((t) => t.node));
  tiles.forEach((t, i) => {
    let anim = null;
    if (t.d.meter != null) {
      const fill = el("div", { style: { width: `${Math.min(1, t.d.meter) * 100}%`, background: t.d.meterColor || t.d.color } });
      t.spark.replaceChildren(el("div", { class: "mini-meter", "aria-hidden": "true" }, fill));
      anim = () => gsap.from(fill, { width: 0, duration: 1.3, ease: "power2.out" });
    } else if (t.d.trend) {
      anim = sparkline(t.spark, t.d.trend, t.d.color);
    }
    reveal(t.node, () => {
      if (t.d.value != null && t.d.text == null) countUp(t.value, t.d.value, t.d.format);
      if (anim) anim();
    }, i * 0.07);
  });
}

/** Run a change, then reload the page's data; show errors in the page banner. */
export async function act(fn, reload) {
  try {
    await fn();
    await reload();
  } catch (e) {
    if (e instanceof Unauthorized) return showLogin(e.message);
    $("page-error").hidden = false;
    $("page-error").textContent = e.message;
  }
}

/** Fetch several endpoints at once; returns {data, errors} or null after sending you to login. */
export async function loadMany(calls) {
  document.body.classList.add("loading");
  const keys = Object.keys(calls);
  const settled = await Promise.allSettled(Object.values(calls));
  document.body.classList.remove("loading");
  const data = {}, errors = {};
  settled.forEach((r, i) => { if (r.status === "fulfilled") data[keys[i]] = r.value; else errors[keys[i]] = r.reason; });
  const bad = Object.values(errors).find((e) => e instanceof Unauthorized || e.status === 503);
  if (bad) { showLogin(bad.message); return null; }
  showApp();
  const failed = Object.keys(errors);
  $("page-error").hidden = !failed.length;
  $("page-error").textContent = failed.length ? `Some parts didn't load (${failed.join(", ")}). Is the API running?` : "";
  return { data, errors };
}

/** After a page renders: recompute scroll triggers and stop replaying entrance animations. */
export function finishRender() {
  if (MOTION && window.ScrollTrigger) ScrollTrigger.refresh();
  state.firstLoad = false;
}

/** Wire the Refresh button with a little spin. */
export function wireRefresh(load) {
  const btn = $("refresh");
  if (!btn) return;
  btn.addEventListener("click", () => {
    if (MOTION) gsap.fromTo(btn, { rotate: 0 }, { rotate: 360, duration: 0.6, ease: "power2.inOut", clearProps: "transform" });
    load();
  });
}

/** Collapsible "+ Add" panel with tabs (optional). */
export function wireAddPanel(onOpen) {
  const panel = $("add-panel"), toggle = $("add-toggle");
  if (!panel || !toggle) return;
  toggle.addEventListener("click", () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (!open) return;
    if (onOpen) onOpen(panel);
    if (MOTION) gsap.from(panel, { opacity: 0, y: -10, duration: 0.35, ease: "power2.out", clearProps: "all" });
    const first = panel.querySelector("form:not([hidden]) input, form:not([hidden]) select");
    if (first) first.focus();
  });
  for (const tab of panel.querySelectorAll('[role="tab"]')) {
    tab.addEventListener("click", () => {
      for (const t of panel.querySelectorAll('[role="tab"]')) t.setAttribute("aria-selected", String(t === tab));
      for (const f of panel.querySelectorAll("form")) f.hidden = f.dataset.form !== tab.dataset.tab;
      $("add-error").textContent = "";
    });
  }
}

/** Submit a form as JSON to the API, then reload. */
export function wireForm(form, path, build, reload, method = "POST") {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const err = $("add-error");
    if (err) err.textContent = "";
    try {
      await api(typeof path === "function" ? path(form) : path, { method, body: JSON.stringify(build(new FormData(form))) });
      form.reset();
      const panel = $("add-panel");
      if (panel && panel.contains(form)) { panel.hidden = true; $("add-toggle").setAttribute("aria-expanded", "false"); }
      await reload();
    } catch (e) {
      if (e instanceof Unauthorized) return showLogin(e.message);
      if (err) err.textContent = e.message;
    }
  });
}

export const opt = (v) => (v === "" || v == null ? null : v);

/** A datetime-local value for "now" (or a Date) in the viewer's time zone. */
export function localInputValue(d = new Date()) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

// --- Now playing (Home and Music) ------------------------------------------------------

let eqTween = null;

export function renderNowPlaying(now) {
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
