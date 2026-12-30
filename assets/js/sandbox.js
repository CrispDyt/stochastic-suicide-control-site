/* Sandbox editor: draw, wire and run a stock-and-flow model in the page.
 * Simulation lives in sd-engine.js; the starting model is model-data.js. */
(function () {
  'use strict';
  const E = window.SDEngine;
  /* Two versions of the model share one canvas. Each keeps its own saved copy,
     undo history and unchanged run to compare with. */
  const VERSIONS = {
    2026: { years: '2026–2036', word: 'calibrated', store: 'suicide-control-sandbox-2026-v1', undo: [], redo: [], original: null },
    2018: { years: '2018–2028', word: 'original', store: 'suicide-control-sandbox-v4', undo: [], redo: [], original: null },
  };
  const CHOICE = 'suicide-control-sandbox-version', OLD_STORES = ['suicide-control-sandbox-v3', 'suicide-control-sandbox-v2', 'suicide-control-sandbox-v1'];
  const $ = (id) => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';

  function h(name, attrs, ...kids) {
    const el = document.createElement(name);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v);
    }
    el.append(...kids.flat().filter((k) => k !== null && k !== undefined));
    return el;
  }
  function s(name, attrs, ...kids) {
    const el = document.createElementNS(SVGNS, name);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  }
  const r1 = (v) => Math.round(v * 10) / 10;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const clone = (o) => JSON.parse(JSON.stringify(o));

  /* ---------- model state ---------- */

  let M, byId, ghostById, linkById, frameById, srcOf, dstOf;
  const sel = new Set();
  const view = { x: 0, y: 0, k: 1 };
  let tool = 'select', detail = 'full';
  let version = 2026, undo = VERSIONS[version].undo, redo = VERSIONS[version].redo;
  let check = { errors: [], deps: {} };
  let now = null, base = null, week = Infinity; // Infinity: the last week
  const DEFAULT_CHARTS = ['annualised_attempt_rate', 'annualised_deaths', '@selected'];
  let charts = DEFAULT_CHARTS.slice();

  function index() {
    byId = new Map(M.elements.map((e) => [e.id, e]));
    ghostById = new Map(M.ghosts.map((g) => [g.id, g]));
    linkById = new Map(M.links.map((l) => [l.id, l]));
    frameById = new Map(M.frames.map((f) => [f.id, f]));
    srcOf = new Map(); dstOf = new Map();
    for (const e of M.elements) {
      if (e.type !== 'stock') continue;
      e.outflows.forEach((f) => srcOf.set(f, e.id));
      e.inflows.forEach((f) => dstOf.set(f, e.id));
    }
    for (const id of [...sel]) if (!byId.has(id) && !ghostById.has(id) && !linkById.has(id)) sel.delete(id);
  }

  const anyId = (id) => byId.get(id) || ghostById.get(id);
  const real = (id) => byId.get(id) || byId.get((ghostById.get(id) || {}).of);
  const title = (e) => (e.label || e.name.replace(/_/g, ' ')).replace(/\s*\n\s*/g, ' ');
  const isConst = (e) => e.type === 'aux' && !e.gf && /^\s*-?[\d.]+(e[+-]?\d+)?\s*$/i.test(e.eqn);
  const isSwitch = (e) => isConst(e) && /(off_on|on_off)$/i.test(e.name) && [0, 1].includes(+e.eqn);
  const halfSize = (e) => (e.type === 'stock' ? [22.5, 17.5] : isSwitch(e) ? [15, 9] : e.type === 'flow' ? [9, 9] : [11, 11]);

  function newId(prefix) {
    let i = 1;
    while (byId.has(prefix + i) || ghostById.has(prefix + i) || linkById.has(prefix + i)) i++;
    return prefix + i;
  }
  function freeName(stem) {
    const used = new Set(M.elements.map((e) => E.canon(e.name)));
    let i = 1;
    while (used.has(E.canon(`${stem}_${i}`))) i++;
    return `${stem}_${i}`;
  }

  /* The model as published. The 2026 version is the 2018 one with its own
     numbers, and with the people and works already under way in July 2026. */
  function published(v) {
    const m = clone(window.ANDREW_MODEL), c = window.CALIBRATION_2026;
    if (+v !== 2026) return m;
    m.name = c.name; Object.assign(m.sim, c.sim);
    for (const e of m.elements) {
      if (c.eqn[e.id] !== undefined) e.eqn = c.eqn[e.id];
      for (const [k, from] of [['fill', c.fill], ['set', c.set], ['range', c.ranges]]) if (from[e.id]) e[k] = clone(from[e.id]);
    }
    return m;
  }
  const span = () => M.sim.window || [2018, 2028];
  const spanText = () => span().map(Math.floor).join('–');

  /* Fill in what the generated file leaves out: connector ids and curvature,
     and each valve's position along its pipe. */
  function prepare(model) {
    M = model;
    M.links.forEach((l, i) => { if (!l.id) l.id = 'l' + i; });
    index();
    for (const l of M.links) {
      if (l.bend !== undefined) continue;
      const a = anyId(l.from), b = anyId(l.to);
      const chord = Math.atan2(a.y - b.y, b.x - a.x) * 180 / Math.PI;
      l.bend = clamp(((l.angle - chord + 540) % 360 + 360) % 360 - 180, -140, 140);
      delete l.angle;
    }
    for (const e of M.elements) if (e.type === 'flow' && e.t === undefined) e.t = project(e.pts, e.x, e.y).t;
  }

  /* Checks a file somebody opens before it replaces the model. */
  function readModel(raw) {
    const bad = (m) => { throw new Error(m); };
    const list = (v) => (Array.isArray(v) ? v : bad('This is not a sandbox model file'));
    const n = (v) => (Number.isFinite(+v) && v !== null ? +v : bad('The file has a position or number that cannot be read'));
    const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : bad('The file has a name or equation that cannot be read'));
    if (!raw || typeof raw !== 'object' || !raw.sim) bad('This is not a sandbox model file');
    const ids = new Set();
    const id = (v) => { v = str(v); if (ids.has(v)) bad(`"${v}" appears twice in the file`); ids.add(v); return v; };
    const sim = { start: n(raw.sim.start), stop: n(raw.sim.stop), stepsPerUnit: Math.round(n(raw.sim.stepsPerUnit)), unit: str(raw.sim.unit || 'week') };
    if (raw.sim.epoch !== undefined) { sim.epoch = n(raw.sim.epoch); sim.unitsPerYear = n(raw.sim.unitsPerYear); }
    if (raw.sim.window) sim.window = list(raw.sim.window).slice(0, 2).map(n);
    if (sim.stop <= sim.start || sim.stepsPerUnit < 1 || (sim.stop - sim.start) * sim.stepsPerUnit > 5e5) bad('The simulation length in the file is not usable');
    const elements = list(raw.elements).map((e) => {
      if (!['stock', 'flow', 'aux'].includes(e.type)) bad('The file has an unknown kind of element');
      const o = { id: id(e.id), type: e.type, name: str(e.name), eqn: str(e.eqn), x: n(e.x), y: n(e.y) };
      if (e.label) o.label = str(e.label);
      if (e.doc) o.doc = str(e.doc);
      if (e.hidden) o.hidden = true;
      if (['top', 'bottom', 'left', 'right'].includes(e.side)) o.side = e.side;
      if (e.gf) o.gf = { x0: n(e.gf.x0), x1: n(e.gf.x1), y0: n(e.gf.y0), y1: n(e.gf.y1), y: list(e.gf.y).map(n) };
      if (o.gf && (o.gf.y.length < 2 || o.gf.x1 <= o.gf.x0)) bad(`The graph of ${o.name} is not usable`);
      if (e.type === 'stock') { o.inflows = list(e.inflows).map(str); o.outflows = list(e.outflows).map(str); if (e.conveyor !== undefined) o.conveyor = str(e.conveyor); if (e.fill) o.fill = [0, 1].map((i) => list(e.fill[i]).map(n)); if (e.set) o.set = list(e.set).map((p) => [n(p[0]), n(p[1])]); }
      if (e.range) o.range = [n(e.range[0]), n(e.range[1])];
      if (e.type === 'flow') {
        o.pts = list(e.pts).map((p) => [n(p[0]), n(p[1])]); if (o.pts.length < 2) bad(`The pipe of ${o.name} is not usable`);
        if (e.leak) o.leak = true; if (e.t !== undefined) o.t = clamp(n(e.t), 0, 1);
        if (e.auto) { o.auto = true; o.off = (e.off || [0, 0]).map(n); o.mid = e.mid === undefined ? 0.5 : n(e.mid); }
      }
      return o;
    });
    const flows = new Set(elements.filter((e) => e.type === 'flow').map((e) => e.id)), ins = new Set(), outs = new Set();
    for (const e of elements) if (e.type === 'stock') {
      for (const [names, seen] of [[e.inflows, ins], [e.outflows, outs]]) for (const f of names) {
        if (!flows.has(f) || seen.has(f)) bad(`The flows of ${e.name} do not match the file`); seen.add(f);
      }
    }
    const known = new Set(ids);
    const ghosts = list(raw.ghosts || []).map((g) => { if (!known.has(g.of)) bad('A ghost points to a missing element'); return { id: id(g.id), of: g.of, x: n(g.x), y: n(g.y), ...(g.side ? { side: str(g.side) } : {}) }; });
    const links = list(raw.links || []).map((l) => { if (!ids.has(l.from) || !known.has(l.to)) bad('A connector points to a missing element'); return { id: id(l.id), from: l.from, to: l.to, bend: clamp(n(l.bend), -150, 150) }; });
    const frames = list(raw.frames || []).map((f) => ({ id: id(f.id), name: str(f.name), x: n(f.x), y: n(f.y), w: n(f.w), h: n(f.h), members: list(f.members || []).filter((m) => known.has(m)) }));
    return { name: str(raw.name || 'Model'), sim, elements, ghosts, links, frames };
  }

  /* Versions saved before the right of the canvas was cleared: clear it there
     too. Anything the person's own equations use is kept, unseen. */
  function dropScratch(model) {
    const { removed, elements } = window.ANDREW_MODEL, off = new Set([...removed.ghosts, ...removed.frames]);
    const hide = new Set([...removed.elements, ...elements.filter((e) => e.hidden).map((e) => e.id)]);
    for (const e of model.elements) if (hide.has(e.id)) e.hidden = true;
    const spare = new Set(removed.elements);
    for (let again = true; again;) {
      again = false;
      const deps = E.compile(model).deps, used = new Set(model.elements.flatMap((e) => (spare.has(e.id) ? [] : deps[e.id])));
      for (const id of [...spare]) if (used.has(id)) { spare.delete(id); again = true; }
    }
    model.elements = model.elements.filter((e) => !spare.has(e.id));
    const shown = new Set(model.elements.filter((e) => !e.hidden).map((e) => e.id));
    model.ghosts = model.ghosts.filter((g) => !(off.has(g.id) && g.x > removed.beyond) && !spare.has(g.of));
    model.ghosts.forEach((g) => shown.add(g.id));
    model.links = model.links.filter((l) => shown.has(l.from) && shown.has(l.to));
    model.frames = model.frames.filter((f) => !off.has(f.id));
    return model;
  }

  /* ---------- history, saving, running ---------- */

  function remember() { pushPast(JSON.stringify(M)); }
  function pushPast(text) {
    if (undo[undo.length - 1] === text) return;
    undo.push(text); if (undo.length > 60) undo.shift();
    redo.length = 0; historyButtons();
  }
  function historyButtons() { $('undo').disabled = !undo.length; $('redo').disabled = !redo.length; }
  function travel(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(M));
    M = JSON.parse(from.pop()); index(); refresh(); historyButtons();
  }
  let saveTimer;
  const keep = (key, text) => { try { localStorage.setItem(key, text); } catch (err) { /* private window or full storage: editing still works */ } };
  function saveNow() { clearTimeout(saveTimer); keep(VERSIONS[version].store, JSON.stringify(M)); }
  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }

  /* Runs go to a worker. Opened straight from disk, browsers refuse workers,
     and the same code then runs in the page. */
  let worker = null, job = 0;
  const waiting = new Map();
  try {
    worker = new Worker('assets/js/sd-engine.js?v=4');
    worker.onmessage = (ev) => { const cb = waiting.get(ev.data.job); waiting.delete(ev.data.job); if (cb) cb(ev.data); };
    worker.onerror = () => { worker = null; for (const [id, cb] of waiting) { waiting.delete(id); cb({ job: id, retry: true }); } };
  } catch (err) { worker = null; }
  /* With a server set in server-config.js, runs go to the Python model there.
     If it cannot be reached, the same run is done here and the page says so.
     `lane` groups runs that are stopped together when newer ones replace them. */
  const SERVER = typeof window.MODEL_SERVER === 'string' ? window.MODEL_SERVER.replace(/\/+$/, '') : null, ENGINE = 'suicide-control-sandbox-engine';
  let python = SERVER !== null;
  const lanes = new Map();
  const stop = (...names) => names.forEach((n) => { (lanes.get(n) || []).forEach((c) => c.abort()); lanes.delete(n); });
  async function ask(model, background, signal) {
    const lost = (why) => { throw Object.assign(new Error(why), { lost: true }); };
    let res, body;
    // Only what the simulation uses: positions and labels stay in the browser.
    const elements = model.elements.map(({ id, name, type, eqn, inflows, outflows, conveyor, leak, gf, fill, set }) => ({ id, name, type, eqn, inflows, outflows, conveyor, leak, gf, fill, set }));
    try { res = await fetch(`${SERVER}/api/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: { sim: model.sim, elements }, background }), signal }); } catch (err) { if (signal.aborted) throw err; lost('The Python server could not be reached'); }
    try { body = await res.json(); } catch (err) { if (signal.aborted) throw err; lost('The Python server did not answer properly'); }
    if (res.ok && body.result) return { result: body.result };
    if (res.status === 422 && body.error) return { error: body.error };
    return lost(body.error && body.error.message ? body.error.message : 'The Python server did not answer properly');
  }
  function simulate(model, done, lane) {
    if (!python) return simulateHere(model, done);
    const id = ++job, control = new AbortController();
    lanes.set(lane, [...(lanes.get(lane) || []), control]);
    ask(model, lane === 'rank', control.signal).then((msg) => { if (!control.signal.aborted) done({ job: id, python: true, ...msg }); }, (err) => {
      if (control.signal.aborted) return;
      if (err.lost) simulateHere(model, (msg) => { if (!control.signal.aborted) done({ ...msg, job: id, lost: err.message }); });
      else done({ job: id, error: { message: err.message } });
    });
    return id;
  }
  function simulateHere(model, done) {
    const id = ++job;
    const inPage = () => setTimeout(() => {
      let out;
      try { out = { job: id, result: E.run(model) }; } catch (err) { out = { job: id, error: { message: err.message, id: err.elementId } }; }
      done(out);
    }, 20);
    if (!worker) { inPage(); return id; }
    waiting.set(id, (msg) => (msg.retry ? inPage() : done(msg)));
    worker.postMessage({ job: id, model });
    return id;
  }
  const wrap = (result) => Object.assign(result, { at: new Map(result.ids.map((id, i) => [id, i])) });

  let runTimer, clock, latest = 0;
  function changed() { traces.clear(); traceJob++; tracing = null; stop('trace'); validate(); saveSoon(); if ($('auto').checked) { clearTimeout(runTimer); runTimer = setTimeout(run, 160); } else status('Changed since the last run'); }
  function validate() {
    const before = new Set(check.errors.map((e) => e.id));
    check = E.compile(M);
    for (const id of new Set([...before, ...check.errors.map((e) => e.id)])) if (byId.has(id)) draw(id);
  }
  function run() {
    clearTimeout(runTimer);
    if (check.errors.length) { stop('run'); clearInterval(clock); latest = 0; showErrors(); return; }
    if (!M.elements.some((e) => e.type === 'stock')) { now = null; status('Add a stock to run the model'); showResults(); return; }
    stop('run'); clearInterval(clock);
    const began = Date.now(), wait = () => status(python ? `Running the Python model on the server… ${Math.round((Date.now() - began) / 1000)} s` : 'Running…');
    wait(); if (python) clock = setInterval(wait, 1000);
    const id = simulate(M, (msg) => {
      if (msg.job !== latest) return;
      clearInterval(clock);
      if (msg.error) { status(msg.error.message, msg.error.id); return; }
      now = wrap(msg.result);
      week = Math.min(week, now.times.length - 1);
      const last = now.times[now.times.length - 1];
      const size = `${last - now.times[0]} ${M.sim.unit}s in ${((last - now.times[0]) * M.sim.stepsPerUnit).toLocaleString('en-AU')} steps`;
      status(msg.python ? `The Python model ran ${size} (${msg.result.seconds} s of computing)` : msg.lost ? `${msg.lost}. Ran ${size} in this browser instead` : SERVER === null ? `Ran ${size}` : `Ran ${size} in this browser`);
      showResults();
      if (detail === 'paths') tracePolicy();
    }, 'run');
    latest = id;
  }
  function status(text, badId) {
    const el = $('status');
    el.replaceChildren(text); el.classList.toggle('bad', badId !== undefined);
    if (badId && byId.has(badId)) el.append(h('button', { type: 'button', onclick: () => go(badId) }, 'Show'));
  }
  function showErrors() {
    const first = check.errors[0], more = check.errors.length - 1, e = byId.get(first.id);
    status(`${title(e)}: ${first.message}${more ? ` (and ${more} more)` : ''}`, first.id);
  }

  /* ---------- geometry ---------- */

  function measure(pts) {
    const seg = []; let total = 0;
    for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(d); total += d; }
    return { seg, total };
  }
  function along(pts, t) {
    const { seg, total } = measure(pts); let left = t * total;
    for (let i = 0; i < seg.length; i++) {
      if (left <= seg[i] || i === seg.length - 1) { const f = seg[i] ? clamp(left / seg[i], 0, 1) : 0; return { x: pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, y: pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f, i }; }
      left -= seg[i];
    }
    return { x: pts[0][0], y: pts[0][1], i: 0 };
  }
  function project(pts, x, y) {
    const { seg, total } = measure(pts); let best = { d: Infinity, t: 0.5, i: 0 }, run0 = 0;
    for (let i = 0; i < seg.length; i++) {
      const [ax, ay] = pts[i], dx = pts[i + 1][0] - ax, dy = pts[i + 1][1] - ay;
      const f = seg[i] ? clamp(((x - ax) * dx + (y - ay) * dy) / (seg[i] * seg[i]), 0, 1) : 0;
      const d = Math.hypot(ax + dx * f - x, ay + dy * f - y);
      if (d < best.d) best = { d, i, t: total ? (run0 + f * seg[i]) / total : 0.5 };
      run0 += seg[i];
    }
    return best;
  }
  function placeValve(f) { const p = along(f.pts, f.t); f.x = r1(p.x); f.y = r1(p.y); }

  /* Right-angled route between two stocks (or free ends). */
  function route(f) {
    const a = byId.get(srcOf.get(f.id)), b = byId.get(dstOf.get(f.id));
    const p = a ? [a.x, a.y] : f.pts[0], q = b ? [b.x, b.y] : f.pts[f.pts.length - 1];
    const dx = q[0] - p[0], dy = q[1] - p[1], H = Math.abs(dx) >= Math.abs(dy);
    const m = H ? 0 : 1, c = 1 - m, dir = Math.sign(H ? dx : dy) || 1; // m: main axis, c: cross axis
    const half = [22.5, 17.5];
    const start = [0, 0], end = [0, 0];
    start[m] = p[m] + (a ? dir * half[m] : 0); end[m] = q[m] - (b ? dir * half[m] : 0);
    const lim = half[c] - 4;
    start[c] = p[c] + (a ? clamp(f.off[0], -lim, lim) : 0); end[c] = q[c] + (b ? clamp(f.off[1], -lim, lim) : 0);
    // Straighten when one line can meet both boxes.
    const lo = Math.max(p[c] - (a ? lim : 0), q[c] - (b ? lim : 0)), hi = Math.min(p[c] + (a ? lim : 0), q[c] + (b ? lim : 0));
    if (lo <= hi) { start[c] = end[c] = clamp((start[c] + end[c]) / 2, lo, hi); f.pts = [start, end].map((v) => v.map(r1)); }
    else {
      const mid = start[m] + (end[m] - start[m]) * f.mid, u = start.slice(), v = end.slice();
      u[m] = v[m] = mid; f.pts = [start, u, v, end].map((w) => w.map(r1));
    }
    placeValve(f);
  }
  function makeAuto(f) {
    if (f.auto) return;
    const a = byId.get(srcOf.get(f.id)), b = byId.get(dstOf.get(f.id)), p = f.pts[0], q = f.pts[f.pts.length - 1];
    const c = Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1]) ? 1 : 0;
    f.off = [a ? r1(p[c] - [a.x, a.y][c]) : 0, b ? r1(q[c] - [b.x, b.y][c]) : 0];
    f.mid = 0.5; f.auto = true;
  }
  /* Move one end of a hand-drawn pipe and keep its corners square. */
  function moveEnd(pts, last, dx, dy) {
    const i = last ? pts.length - 1 : 0, j = last ? i - 1 : 1;
    const horizontal = Math.abs(pts[i][0] - pts[j][0]) >= Math.abs(pts[i][1] - pts[j][1]);
    pts[i] = [r1(pts[i][0] + dx), r1(pts[i][1] + dy)];
    pts[j] = horizontal ? [pts[j][0], r1(pts[j][1] + dy)] : [r1(pts[j][0] + dx), pts[j][1]];
  }

  /* Move a set of items by (dx, dy) from their saved positions. */
  function geometry() {
    return { nodes: new Map([...M.elements, ...M.ghosts].map((e) => [e.id, { x: e.x, y: e.y, pts: e.pts && e.pts.map((p) => p.slice()), auto: e.auto, off: e.off && e.off.slice(), mid: e.mid }])) };
  }
  function shift(ids, saved, dx, dy) {
    const touched = new Set();
    for (const id of ids) {
      const e = anyId(id); if (!e || e.type === 'flow') continue;
      const o = saved.nodes.get(id); e.x = r1(o.x + dx); e.y = r1(o.y + dy); touched.add(id);
    }
    for (const f of M.elements) {
      if (f.type !== 'flow') continue;
      const a = srcOf.get(f.id), b = dstOf.get(f.id), am = ids.has(a), bm = ids.has(b), own = ids.has(f.id);
      if (!am && !bm && !(own && !a && !b)) continue;
      const o = saved.nodes.get(f.id);
      f.pts = o.pts.map((p) => p.slice()); f.auto = o.auto; f.off = o.off; f.mid = o.mid;
      if (!f.auto) { delete f.auto; delete f.off; delete f.mid; }
      if ((am || !a) && (bm || !b) && (own || (a && b))) f.pts = f.pts.map((p) => [r1(p[0] + dx), r1(p[1] + dy)]);
      else if (f.auto) { route(f); touched.add(f.id); continue; }
      else if (f.pts.length === 2) {
        const c = Math.abs(f.pts[1][0] - f.pts[0][0]) >= Math.abs(f.pts[1][1] - f.pts[0][1]) ? dy : dx;
        if (Math.abs(c) < 0.5) { moveEnd(f.pts, bm && !am, dx, dy); if (am && bm) moveEnd(f.pts, true, dx, dy); }
        else {
          // Offsets are read against the saved stock positions, before the move.
          const pos = (id) => saved.nodes.get(id), h1 = c === dy ? 1 : 0;
          f.off = [a ? r1(o.pts[0][h1] - [pos(a).x, pos(a).y][h1]) : 0, b ? r1(o.pts[1][h1] - [pos(b).x, pos(b).y][h1]) : 0];
          f.mid = 0.5; f.auto = true; route(f); touched.add(f.id); continue;
        }
      } else { if (am) moveEnd(f.pts, false, dx, dy); if (bm) moveEnd(f.pts, true, dx, dy); }
      placeValve(f); touched.add(f.id);
    }
    for (const l of M.links) if (touched.has(l.from) || touched.has(l.to)) touched.add(l.id);
    return touched;
  }

  /* A connector is a circular arc that leaves its source `bend` degrees off
     the straight line, as in STELLA. */
  function arc(l) {
    const a = anyId(l.from), b = anyId(l.to), dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
    const th = (Math.abs(l.bend) < 2 ? 0 : l.bend) * Math.PI / 180, ch = Math.atan2(-dy, dx);
    const point = (u) => {
      if (!th) return [a.x + dx * u, a.y + dy * u];
      const k = d / (2 * Math.sin(th)), p0 = ch + th, p = p0 - 2 * th * u;
      return [a.x - k * (Math.sin(p) - Math.sin(p0)), a.y - k * (Math.cos(p) - Math.cos(p0))];
    };
    const inside = (e, p, pad) => { const [w, hh] = halfSize(real(e.id)); return e.type === 'stock' || isSwitch(real(e.id)) || real(e.id).type === 'stock' ? Math.abs(p[0] - e.x) < w + pad && Math.abs(p[1] - e.y) < hh + pad : Math.hypot(p[0] - e.x, p[1] - e.y) < w + pad; };
    let u0 = 0, u1 = 1;
    while (u0 < 0.48 && inside(a, point(u0), 1)) u0 += 0.02;
    while (u1 > 0.52 && inside(b, point(u1), 3)) u1 -= 0.02;
    const p = point(u0).map(r1), q = point(u1).map(r1);
    const path = th ? `M${p}A${r1(Math.abs(d / (2 * Math.sin(th))))} ${r1(Math.abs(d / (2 * Math.sin(th))))} 0 ${Math.abs(2 * th) * (u1 - u0) > Math.PI ? 1 : 0} ${th > 0 ? 1 : 0} ${q}` : `M${p}L${q}`;
    return { path, mid: point(0.5) };
  }

  /* ---------- drawing ---------- */

  const dom = new Map(); // id -> svg group
  function put(layer, id, el) { onTrace(id, el); const old = dom.get(id); if (old) old.replaceWith(el); else $(layer).append(el); dom.set(id, el); }

  function labelLines(e) {
    if (e.label) return e.label.split('\n').map((x) => x.trim()).filter(Boolean).flatMap((x) => fold(x, 30));
    return fold(e.name.replace(/_/g, ' '), 20);
  }
  function fold(text, max) {
    const out = [];
    for (const w of text.split(/\s+/)) { const l = out[out.length - 1]; if (l !== undefined && (l + ' ' + w).length <= max) out[out.length - 1] = l + ' ' + w; else out.push(w); }
    return out;
  }
  function label(e, item) {
    const lines = labelLines(e), [w, hh] = halfSize(e), side = item.side || (e.type === 'stock' ? 'top' : 'bottom'), lh = 10.5;
    const t = s('text', {});
    let x = 0, y = hh + 11;
    if (side === 'top') y = -hh - 5 - (lines.length - 1) * lh;
    if (side === 'left' || side === 'right') { x = (side === 'left' ? -1 : 1) * (w + 5); y = 3 - (lines.length - 1) * lh / 2; t.style.textAnchor = side === 'left' ? 'end' : 'start'; }
    lines.forEach((line, i) => { const ts = s('tspan', { x, y: r1(y + i * lh) }); ts.textContent = line; t.append(ts); });
    return t;
  }

  function drawNode(item) {
    const e = real(item.id), ghost = item !== e, [w, hh] = halfSize(e);
    const g = s('g', { transform: `translate(${item.x} ${item.y})`, 'data-id': item.id });
    const cls = ['node', e.type]; if (ghost) cls.push('ghost');
    if (sel.has(item.id)) cls.push('sel');
    if (check.errors.some((x) => x.id === e.id)) cls.push('bad');
    if (e.type === 'stock') {
      g.append(s('rect', { class: 'box', x: -w, y: -hh, width: 2 * w, height: 2 * hh }));
      if (!ghost) g.append(s('rect', { class: 'level', x: -w + 1, y: hh, width: 2 * w - 2, height: 0 }));
      if (e.conveyor !== undefined) g.append(s('path', { class: 'slats', d: `M${-w / 2} ${-hh}V${-hh + 6}M0 ${-hh}V${-hh + 6}M${w / 2} ${-hh}V${-hh + 6}` }));
      const v = s('text', { class: 'val', y: 4 }); g.append(v);
    } else if (isSwitch(e)) {
      const on = +e.eqn === 1; if (on) cls.push('live');
      g.append(s('rect', { class: 'toggle', x: -w, y: -hh, width: 2 * w, height: 2 * hh, rx: hh, 'data-switch': e.id }), s('circle', { class: 'knob', cx: on ? w - hh : hh - w, r: hh - 2.5 }));
    } else {
      if (isConst(e)) cls.push('const');
      g.append(s('circle', { class: 'dot', r: w }));
      if (e.gf) g.append(s('path', { class: 'curve', d: 'M-6 3C-3 -7 3 7 6 -3' }));
      if (e.type === 'flow') g.append(s('path', { class: 'curve', d: 'M0 -9V-14M-4 -14H4' }));
    }
    g.append(label(e, item));
    g.setAttribute('class', cls.join(' '));
    put('nodes', item.id, g);
    if (e.type === 'stock') fill(item.id);
  }

  function drawPipe(f) {
    const g = s('g', { class: 'pipe' + (sel.has(f.id) ? ' sel' : ''), 'data-id': f.id });
    const pts = f.pts, n = pts.length, [bx, by] = pts[n - 1], [ax, ay] = pts[n - 2];
    const ang = Math.atan2(by - ay, bx - ax), back = [r1(bx - 8 * Math.cos(ang)), r1(by - 8 * Math.sin(ang))];
    const d = 'M' + pts.slice(0, -1).concat([back]).map((p) => p.join(' ')).join('L');
    g.append(s('path', { class: 'hit', d }), s('path', { class: 'outer', d }), s('path', { class: 'inner', d }));
    const tip = (o, r) => `${r1(bx - 9 * Math.cos(ang) + r * Math.cos(ang + o))} ${r1(by - 9 * Math.sin(ang) + r * Math.sin(ang + o))}`;
    g.append(s('path', { class: 'head', d: `M${bx} ${by}L${tip(Math.PI / 2, 6)}L${tip(-Math.PI / 2, 6)}Z` }));
    const cloud = ([x, y], end) => s('path', { class: 'cloud', 'data-end': end, d: `M${x - 9} ${y + 5}a5 5 0 0 1 1-9a7 7 0 0 1 13-1a5 5 0 0 1 3 10z` });
    if (!srcOf.has(f.id)) g.append(cloud(pts[0], 0));
    if (!dstOf.has(f.id)) g.append(cloud(pts[n - 1], 1));
    const v = s('g', { class: 'node flow valve' + (check.errors.some((x) => x.id === f.id) ? ' bad' : '') + (sel.has(f.id) ? ' sel' : ''), transform: `translate(${f.x} ${f.y})`, 'data-valve': 1 });
    v.append(s('circle', { class: 'dot', r: 8 }), s('path', { d: 'M0 -8V-13M-4 -13H4' }));
    if (f.gf) v.append(s('path', { class: 'curve', d: 'M-5 2C-2 -6 2 6 5 -2' }));
    v.append(label(f, f)); g.append(v);
    put('pipes', f.id, g);
  }

  function drawLink(l) {
    const to = byId.get(l.to), from = real(l.from);
    const used = (check.deps[to.id] || []).includes(from.id) || (to.conveyor && E.tokenize(to.conveyor).some((t) => t.t === 'id' && E.canon(t.v) === E.canon(from.name)));
    const on = sel.has(l.id) || sel.has(l.from) || sel.has(l.to);
    const g = s('g', { class: 'link' + (on ? ' on' : '') + (used ? '' : ' unused'), 'data-id': l.id });
    const a = arc(l);
    g.append(s('path', { class: 'line', d: a.path }), s('path', { class: 'hit', d: a.path }));
    put('links', l.id, g);
  }

  function drawFrame(f) {
    const g = s('g', { class: 'frame' + (f.members.some((id) => byId.has(id) && byId.get(id).type === 'stock') ? '' : ' nostock'), 'data-frame': f.id });
    const t = s('text', { x: f.x + 9, y: f.y + 16 }); t.textContent = f.name;
    g.append(s('rect', { class: 'body', x: f.x, y: f.y, width: f.w, height: f.h, rx: 6 }), s('rect', { class: 'grip', x: f.x, y: f.y, width: f.w, height: 24, rx: 6 }), t);
    put('frames', f.id, g);
  }

  function draw(id) {
    if (linkById.has(id)) drawLink(linkById.get(id));
    else if (frameById.has(id)) drawFrame(frameById.get(id));
    else { const e = anyId(id); if (e && !e.hidden) { if (e.type === 'flow') drawPipe(e); else drawNode(e); } }
  }
  function drawAll() {
    for (const layer of ['frames', 'links', 'pipes', 'nodes']) $(layer).replaceChildren();
    dom.clear();
    M.frames.forEach(drawFrame); M.links.forEach(drawLink);
    M.elements.forEach((e) => { if (!e.hidden) { if (e.type === 'flow') drawPipe(e); else drawNode(e); } });
    M.ghosts.forEach(drawNode);
    $('findList').replaceChildren(...M.elements.map((e) => h('option', { value: title(e) })));
    $('modelName').textContent = M.name;
    overlay(); mini();
  }

  /* Drag handles for the one selected pipe or connector. */
  function overlay() {
    const box = $('overlay'); box.replaceChildren();
    if (sel.size !== 1) return;
    const id = [...sel][0], f = byId.get(id), l = linkById.get(id);
    if (f && f.hidden) return;
    if (f && f.type === 'flow') f.pts.forEach((p, i) => { if (i === 0 || i === f.pts.length - 1) box.append(s('circle', { class: 'handle', cx: p[0], cy: p[1], r: 5, 'data-handle': i ? 1 : 0 })); });
    if (l) { const m = arc(l).mid; box.append(s('circle', { class: 'handle', cx: r1(m[0]), cy: r1(m[1]), r: 5, 'data-bend': 1 })); }
  }

  function bounds() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
    for (const e of [...M.elements, ...M.ghosts]) { if (e.hidden || (detail === 'core' && (!e.type || e.type === 'aux'))) continue; add(e.x, e.y); if (e.pts) e.pts.forEach((p) => add(p[0], p[1])); }
    if (detail === 'full') for (const f of M.frames) { add(f.x, f.y); add(f.x + f.w, f.y + f.h); }
    return x0 === Infinity ? { x: 0, y: 0, w: 900, h: 600 } : { x: x0 - 60, y: y0 - 50, w: x1 - x0 + 120, h: y1 - y0 + 110 };
  }
  const area = () => { const b = $('canvas').getBoundingClientRect(); return b.width ? b : { left: 0, top: 0, width: 800, height: 500 }; };
  function look() {
    $('world').setAttribute('transform', `translate(${r1(view.x)} ${r1(view.y)}) scale(${+view.k.toFixed(4)})`);
    $('dots').setAttribute('patternTransform', `translate(${view.x} ${view.y}) scale(${view.k})`);
    $('canvas').classList.toggle('far', view.k < 0.42);
    $('canvas').classList.toggle('core', detail === 'core');
    $('world').style.setProperty('--label', clamp(0.8 / view.k, 1, 2).toFixed(2));
    miniView();
  }
  function frameOn(b, maxK) {
    const a = area(), left = detail === 'paths' ? 0 : 86; // the palette covers the left edge
    view.k = clamp(Math.min((a.width - left) / b.w, a.height / b.h), 0.08, maxK || 1.6);
    view.x = left + (a.width - left - b.w * view.k) / 2 - b.x * view.k; view.y = (a.height - b.h * view.k) / 2 - b.y * view.k;
    look();
  }
  function zoom(f, cx, cy) {
    const a = area(); if (cx === undefined) { cx = a.width / 2; cy = a.height / 2; }
    const k = clamp(view.k * f, 0.08, 4);
    view.x = cx - (cx - view.x) * k / view.k; view.y = cy - (cy - view.y) * k / view.k; view.k = k; look();
  }
  const world = (ev) => { const a = area(); return [(ev.clientX - a.left - view.x) / view.k, (ev.clientY - a.top - view.y) / view.k]; };

  let miniBox;
  function mini() {
    miniBox = bounds();
    const m = $('mini'); m.setAttribute('viewBox', [miniBox.x, miniBox.y, miniBox.w, miniBox.h].map(r1).join(' '));
    m.replaceChildren(...M.frames.map((f) => s('rect', { class: 'f', x: f.x, y: f.y, width: f.w, height: f.h })),
      ...M.elements.filter((e) => e.type === 'stock' && !e.hidden).map((e) => s('rect', { class: 's', x: e.x - 30, y: e.y - 24, width: 60, height: 48 })), s('rect', { class: 'v', 'stroke-width': 14 }));
    miniView();
  }
  function miniView() {
    const v = $('mini').querySelector('.v'); if (!v) return;
    const a = area(); v.setAttribute('x', -view.x / view.k); v.setAttribute('y', -view.y / view.k); v.setAttribute('width', a.width / view.k); v.setAttribute('height', a.height / view.k);
  }

  function refresh() { traces.clear(); if (detail === 'paths' && !canTrace()) setDetail('full'); $('pathsButton').hidden = !canTrace(); validate(); drawAll(); look(); inspector(); levers(); changed(); }

  /* ---------- selection ---------- */

  function select(ids, add) {
    const old = new Set(sel);
    if (!add) sel.clear();
    for (const id of ids) if (add && old.has(id)) sel.delete(id); else sel.add(id);
    const touch = new Set([...old, ...sel]);
    for (const l of M.links) if (touch.has(l.from) || touch.has(l.to)) touch.add(l.id);
    touch.forEach(draw); overlay(); inspector();
    if (charts.includes('@selected')) drawCharts();
  }
  function go(id) {
    let e = anyId(id); if (!e) return;
    if (onDiagram()) { onModel = fromDiagram = true; showDiagram(); drawAll(); drawJumps(); }
    if (e.hidden) { // no place of its own on the canvas: show a ghost of it, or only its details
      const g = M.ghosts.find((o) => o.of === id);
      if (!g) return select([id]);
      e = g; id = g.id;
    }
    if (detail === 'core' && e.type !== 'stock' && e.type !== 'flow') setDetail('full');
    const a = area(); view.k = Math.max(view.k, 1); view.x = a.width / 2 - e.x * view.k; view.y = a.height / 2 - e.y * view.k; look();
    select([id]);
    const g = dom.get(id); if (g) { g.classList.add('found'); setTimeout(() => g.classList.remove('found'), 1200); }
  }
  function setDetail(d) {
    const from = detail; detail = d; document.querySelectorAll('[data-detail]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.detail === d));
    if ((d === 'paths') !== (from === 'paths')) { trace = null; onModel = false; sel.clear(); if (d === 'paths') setTool('select'); drawAll(); inspector(); levers(); }
    showDiagram(); document.body.classList.toggle('paths', d === 'paths'); mini(); look();
    if (d === 'paths') tracePolicy(); else if (from === 'paths' && M.elements.length) home();
  }

  /* ---------- edits ---------- */

  function addNode(type, x, y) {
    remember();
    const e = { id: newId(type), type, name: freeName(type === 'stock' ? 'Stock' : 'Converter'), eqn: '0', x: r1(x), y: r1(y) };
    if (type === 'stock') { e.inflows = []; e.outflows = []; }
    M.elements.push(e); index(); drawNode(e); mini(); setTool('select'); select([e.id]); changed(); names();
    const field = $('inspector').querySelector('input'); if (field) { field.focus(); field.select(); }
  }
  function names() { $('findList').replaceChildren(...M.elements.map((e) => h('option', { value: title(e) }))); }

  function addFlow(from, to, p, q) {
    if (from && from === to) return toast('A flow needs two different ends');
    remember();
    const f = { id: newId('flow'), type: 'flow', name: freeName('Flow'), eqn: '0', x: 0, y: 0, t: 0.5, pts: [p.map(r1), q.map(r1)], auto: true, off: [0, 0], mid: 0.5 };
    M.elements.push(f);
    if (from) { const a = byId.get(from); if (a.conveyor !== undefined && a.outflows.some((o) => !(byId.get(o) || {}).leak)) f.leak = true; a.outflows.push(f.id); }
    if (to) byId.get(to).inflows.push(f.id);
    index();
    const twin = M.elements.filter((o) => o !== f && o.type === 'flow' && from && to && [srcOf.get(o.id), dstOf.get(o.id)].sort().join() === [from, to].sort().join()).length;
    if (twin) f.off = [twin % 2 ? 10 : -10, twin % 2 ? 10 : -10];
    route(f); drawPipe(f); mini(); setTool('select'); select([f.id]); changed(); names();
  }

  function addLink(from, to) {
    const target = real(to), source = real(from);
    if (!target || target.id === source.id) return;
    to = target.id;
    if (target.type === 'stock') return toast('A stock changes only through its flows. Connect to the flow instead');
    if (M.links.some((l) => real(l.from).id === source.id && l.to === to)) return toast('These two are already connected');
    remember();
    const l = { id: newId('l'), from, to, bend: 28 };
    M.links.push(l); index();
    if (target.eqn.trim() === '0') target.eqn = source.name; // a new element starts from its first cause
    validate(); draw(l.id); draw(to); setTool('select'); select([to]); changed();
    if (!(check.deps[to] || []).includes(source.id)) toast(`Connected. Now use ${source.name} in the equation of ${title(target)}`);
  }

  function attach(f, end, stockId) {
    const map = end ? dstOf : srcOf, listName = end ? 'inflows' : 'outflows', old = byId.get(map.get(f.id));
    if (old && old.id !== stockId) old[listName] = old[listName].filter((x) => x !== f.id);
    if (stockId && !(old && old.id === stockId)) {
      const st = byId.get(stockId);
      if (!end) { if (st.conveyor !== undefined && st.outflows.some((o) => !byId.get(o).leak)) f.leak = true; else delete f.leak; }
      st[listName].push(f.id);
    }
    if (!stockId && !end) delete f.leak;
    index();
  }

  function removeSelected() {
    if (!sel.size) return;
    remember();
    const gone = new Set(sel);
    for (const g of M.ghosts) if (gone.has(g.of)) gone.add(g.id);
    for (const e of M.elements) if (e.type === 'stock') { e.inflows = e.inflows.filter((f) => !gone.has(f)); e.outflows = e.outflows.filter((f) => !gone.has(f)); }
    M.links = M.links.filter((l) => !gone.has(l.id) && !gone.has(l.from) && !gone.has(l.to));
    M.elements = M.elements.filter((e) => !gone.has(e.id)); M.ghosts = M.ghosts.filter((g) => !gone.has(g.id));
    M.frames.forEach((f) => { f.members = f.members.filter((m) => !gone.has(m)); });
    sel.clear(); index(); refresh();
  }

  /* Connectors follow the equation: add what it uses, drop what it stopped using. */
  function syncLinks(e) {
    const used = new Set(check.deps[e.id] || []);
    if (check.errors.some((x) => x.id === e.id) || e.type === 'stock') return;
    M.links = M.links.filter((l) => l.to !== e.id || used.has(real(l.from).id));
    for (const d of used) if (!e.hidden && !M.links.some((l) => l.to === e.id && real(l.from).id === d)) {
      const from = byId.get(d).hidden ? (M.ghosts.find((g) => g.of === d) || {}).id : d;
      if (from) { M.links.push({ id: newId('l'), from, to: e.id, bend: 28 }); index(); }
    }
    index();
  }
  function setEquation(e, field, text) {
    if (e[field] === text) return;
    remember(); e[field] = text; validate();
    if (field === 'eqn') syncLinks(e);
    drawAll(); inspector(); levers(); changed();
  }
  function setValue(e, value) { // constants: no wiring to update, so redraw one element only
    if (!Number.isFinite(+value) || String(value).trim() === '' || +value === +e.eqn) return;
    remember(); e.eqn = String(+value); draw(e.id); M.ghosts.forEach((g) => { if (g.of === e.id) draw(g.id); });
    inspector(); levers(); changed();
  }

  const RESERVED = new Set([...E.functions, 'TIME', 'DT', 'STARTTIME', 'STOPTIME', 'PI', 'IF', 'THEN', 'ELSE', 'AND', 'OR', 'NOT', 'MOD']);
  function rename(e, text) {
    const name = text.trim().replace(/[^\w\u00c0-\uffff]+/g, '_').replace(/^_+|_+$/g, '');
    if (!name || name === e.name) return inspector();
    if (/^\d/.test(name) || !E.canon(name)) { toast('Start the name with a letter, and use at least one of a–z'); return inspector(); }
    if (RESERVED.has(name.toUpperCase())) { toast(`"${name}" is a built-in word. Choose another name`); return inspector(); }
    if (M.elements.some((o) => o !== e && E.canon(o.name) === E.canon(name))) { toast(`"${name}" is already used`); return inspector(); }
    remember();
    const old = E.canon(e.name);
    const swap = (eqn) => {
      let toks; try { toks = E.tokenize(eqn); } catch (err) { return eqn; }
      for (const t of toks.reverse()) if (t.t === 'id' && E.canon(t.v) === old) eqn = eqn.slice(0, t.at) + name + eqn.slice(t.at + t.v.length + (t.quoted ? 2 : 0));
      return eqn;
    };
    for (const o of M.elements) { o.eqn = swap(o.eqn); if (o.conveyor !== undefined) o.conveyor = swap(o.conveyor); }
    e.name = name; delete e.label; refresh();
  }

  /* ---------- pointer ---------- */

  function setTool(t) {
    tool = t;
    document.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tool === t));
    $('canvas').classList.toggle('placing', t !== 'select');
    $('hint').textContent = {
      select: 'Drag a box to move it; its pipes and connectors follow. Drag a section by its title. Drag the background to pan, scroll to zoom, and hold Shift to select several.',
      stock: 'Click where the stock should go, or drag it from the palette.',
      aux: 'Click where the converter should go, or drag it from the palette.',
      flow: 'Drag from one stock to another. Start or finish on empty space for a cloud.',
      link: 'Drag from the cause to the element it affects.',
    }[t];
  }
  let toastTimer;
  function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4200); }

  function hit(ev) { // what is under the pointer, ignoring the preview layer
    for (const el of document.elementsFromPoint(ev.clientX, ev.clientY)) {
      if (!el.closest || el.closest('#overlay')) continue;
      const g = el.closest('[data-id]'); if (g && g.closest('#canvas')) return g.dataset.id;
    }
    return null;
  }
  const stockAt = (ev) => { const id = hit(ev), e = id && byId.get(id); return e && e.type === 'stock' ? id : null; };

  const canvas = $('canvas'), touches = new Map();
  let act = null, frameReq = 0;
  const later = (fn) => { cancelAnimationFrame(frameReq); frameReq = requestAnimationFrame(fn); };

  canvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 && ev.button !== 1) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(ev.pointerId);
    touches.set(ev.pointerId, [ev.clientX, ev.clientY]);
    if (touches.size === 2) { if (act && act.cancel) act.cancel(); act = pinch(); return; }
    if (act) return;
    const p = world(ev), id = hit(ev), t = ev.target;
    if (onDiagram()) { const step = t.closest('[data-step]'); act = pan(ev, step && (() => go(step.dataset.step))); return; }
    if (ev.button === 1) act = pan(ev);
    else if (tool === 'stock' || tool === 'aux') { ev.preventDefault(); act = { up: (e2) => { const q = world(e2); addNode(tool, q[0], q[1]); } }; }
    else if (tool === 'flow' || tool === 'link') act = wire(p, id);
    else if (t.dataset.handle !== undefined) act = dragEnd(byId.get([...sel][0]), +t.dataset.handle);
    else if (t.dataset.end !== undefined) { select([id]); act = dragEnd(byId.get(id), +t.dataset.end); }
    else if (t.dataset.bend) act = dragBend(linkById.get([...sel][0]));
    else if (t.closest('.grip')) act = dragFrame(frameById.get(t.closest('[data-frame]').dataset.frame), p);
    else if (id && ev.shiftKey) { select([id], true); act = {}; }
    else if (id) act = dragItems(id, p, t);
    else if (ev.shiftKey) act = marquee(p);
    else act = pan(ev);
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (touches.has(ev.pointerId)) touches.set(ev.pointerId, [ev.clientX, ev.clientY]);
    if (act && act.move) act.move(ev, world(ev));
  });
  const finish = (ev) => {
    touches.delete(ev.pointerId);
    const a = act; act = null; canvas.classList.remove('panning');
    if (a && ev.type === 'pointerup' && a.up) a.up(ev, world(ev));
    else if (a && ev.type !== 'pointerup' && a.cancel) a.cancel();
  };
  canvas.addEventListener('pointerup', finish); canvas.addEventListener('pointercancel', finish);
  canvas.addEventListener('wheel', (ev) => { ev.preventDefault(); const a = area(); zoom(Math.exp(-clamp(ev.deltaY * (ev.deltaMode ? 30 : 1), -120, 120) * (ev.ctrlKey ? 0.008 : 0.0022)), ev.clientX - a.left, ev.clientY - a.top); }, { passive: false });

  function pan(ev, click) {
    const x = ev.clientX - view.x, y = ev.clientY - view.y, x0 = ev.clientX, y0 = ev.clientY; let moved = false;
    canvas.classList.add('panning');
    return { move: (e) => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 3) moved = true; view.x = e.clientX - x; view.y = e.clientY - y; later(look); }, up: () => { if (moved) return; if (click) click(); else if (sel.size) select([]); } };
  }
  function pinch() {
    const get = () => { const [a, b] = [...touches.values()], r = area(); return { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, x: (a[0] + b[0]) / 2 - r.left, y: (a[1] + b[1]) / 2 - r.top }; };
    let last = get();
    return { move: () => { if (touches.size < 2) return; const n = get(); view.x += n.x - last.x; view.y += n.y - last.y; zoom(n.d / last.d, n.x, n.y); last = n; } };
  }

  function dragItems(id, p, target) {
    const before = JSON.stringify(M), saved = geometry(), link = linkById.has(id);
    if (!sel.has(id)) select([id]);
    const only = sel.size === 1 && byId.get(id) && byId.get(id).type === 'flow' && (srcOf.has(id) || dstOf.has(id));
    const ids = new Set(sel); let moved = false, touched = new Set();
    return {
      move: (e, q) => {
        if (link || (!moved && Math.hypot(q[0] - p[0], q[1] - p[1]) * view.k < 4)) return;
        moved = true;
        later(() => { touched = only ? slideValve(byId.get(id), q) : shift(ids, saved, q[0] - p[0], q[1] - p[1]); touched.forEach(draw); overlay(); });
      },
      up: (e, q) => {
        cancelAnimationFrame(frameReq);
        if (moved) { (only ? slideValve(byId.get(id), q) : shift(ids, saved, q[0] - p[0], q[1] - p[1])).forEach(draw); overlay(); pushPast(before); mini(); saveSoon(); }
        else if (target.dataset.switch) { const w = byId.get(target.dataset.switch); setValue(w, 1 - +w.eqn); }
        else if (sel.size > 1) select([id]);
      },
      cancel: () => { shift(ids, saved, 0, 0).forEach(draw); },
    };
  }
  /* The valve slides along its pipe; on a middle stretch it carries the stretch. */
  function slideValve(f, q) {
    const i = project(f.pts, f.x, f.y).i, last = f.pts.length - 2;
    if (i > 0 && i < last) {
      const vertical = Math.abs(f.pts[i][0] - f.pts[i + 1][0]) < Math.abs(f.pts[i][1] - f.pts[i + 1][1]), m = vertical ? 0 : 1;
      if (f.auto) { const a = f.pts[0][m], b = f.pts[3][m]; f.mid = clamp((q[m] - a) / (b - a || 1), 0.08, 0.92); route(f); }
      else { f.pts[i][m] = r1(q[m]); f.pts[i + 1][m] = r1(q[m]); }
    }
    f.t = clamp(project(f.pts, q[0], q[1]).t, 0.06, 0.94); placeValve(f);
    return new Set([f.id, ...M.links.filter((l) => l.from === f.id || l.to === f.id).map((l) => l.id)]);
  }

  function dragFrame(f, p) {
    const before = JSON.stringify(M), saved = geometry(), x = f.x, y = f.y;
    const inside = (e) => e.x >= x && e.x <= x + f.w && e.y >= y && e.y <= y + f.h;
    const ids = new Set([...M.elements, ...M.ghosts].filter(inside).map((e) => e.id)); let moved = false;
    const apply = (q) => { const dx = q[0] - p[0], dy = q[1] - p[1]; f.x = r1(x + dx); f.y = r1(y + dy); shift(ids, saved, dx, dy).forEach(draw); draw(f.id); overlay(); };
    return { move: (e, q) => { moved = true; later(() => apply(q)); }, up: (e, q) => { cancelAnimationFrame(frameReq); if (moved) { apply(q); pushPast(before); mini(); saveSoon(); } }, cancel: () => apply(p) };
  }

  function mark(id) { document.querySelectorAll('.target').forEach((g) => g.classList.remove('target')); if (id && dom.get(id)) dom.get(id).classList.add('target'); }

  function dragEnd(f, end) {
    const before = JSON.stringify(M), i = () => (end ? f.pts.length - 1 : 0);
    const line = s('path', { class: 'rubber' }); let q = null;
    return {
      move: (e, w) => { q = w; const o = f.pts[end ? 0 : f.pts.length - 1]; line.setAttribute('d', `M${o}L${w.map(r1)}`); if (!line.parentNode) $('overlay').append(line); mark(stockAt(e)); },
      up: (e) => {
        mark(null); line.remove(); if (!q) return;
        const st = stockAt(e), other = (end ? srcOf : dstOf).get(f.id);
        if (st && st === other) return toast('A flow needs two different ends');
        attach(f, end, st); f.pts[i()] = q.map(r1); f.auto = undefined; makeAuto(f); f.off = [0, 0]; route(f);
        pushPast(before); validate(); draw(f.id); M.links.forEach((l) => { if (l.from === f.id || l.to === f.id) draw(l.id); });
        overlay(); inspector(); mini(); changed();
      },
      cancel: () => { mark(null); line.remove(); },
    };
  }
  function dragBend(l) {
    const before = JSON.stringify(M);
    return {
      move: (e, q) => {
        const a = anyId(l.from), b = anyId(l.to), d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const off = ((q[0] - (a.x + b.x) / 2) * (b.y - a.y) - (q[1] - (a.y + b.y) / 2) * (b.x - a.x)) / d; // left of travel is positive
        l.bend = r1(clamp(2 * Math.atan2(2 * off, d) * 180 / Math.PI, -140, 140)); later(() => { draw(l.id); overlay(); });
      },
      up: () => { draw(l.id); overlay(); pushPast(before); saveSoon(); },
    };
  }
  function wire(p, id) {
    const from = tool === 'flow' ? (id && byId.get(id) && byId.get(id).type === 'stock' ? id : null) : (anyId(id) ? id : null);
    if (tool === 'link' && !from) { toast('Start on the element that has the effect'); return {}; }
    const o = from ? [anyId(from).x, anyId(from).y] : p, line = s('path', { class: 'rubber' }), kind = tool; let far = false;
    return {
      move: (e, q) => { far = Math.hypot(q[0] - p[0], q[1] - p[1]) * view.k > 12; line.setAttribute('d', `M${o.map(r1)}L${q.map(r1)}`); if (!line.parentNode) $('overlay').append(line); const t = kind === 'flow' ? stockAt(e) : hit(e); mark(t !== from ? t : null); },
      up: (e, q) => {
        mark(null); line.remove();
        if (!far) return toast(kind === 'flow' ? 'Press and drag to draw the pipe' : 'Press and drag to the element it affects');
        if (kind === 'flow') return addFlow(from, stockAt(e), p, q);
        const to = hit(e); if (to && anyId(to)) addLink(from, to); else toast('Finish on another element');
      },
      cancel: () => { mark(null); line.remove(); },
    };
  }
  function marquee(p) {
    const box = s('rect', { class: 'marquee' }); let q = p;
    return {
      move: (e, w) => { q = w; box.setAttribute('x', Math.min(p[0], q[0])); box.setAttribute('y', Math.min(p[1], q[1])); box.setAttribute('width', Math.abs(q[0] - p[0])); box.setAttribute('height', Math.abs(q[1] - p[1])); if (!box.parentNode) $('overlay').append(box); },
      up: () => { box.remove(); const x0 = Math.min(p[0], q[0]), x1 = Math.max(p[0], q[0]), y0 = Math.min(p[1], q[1]), y1 = Math.max(p[1], q[1]); select([...M.elements, ...M.ghosts].filter((e) => !e.hidden && (detail === 'full' || e.type === 'stock' || e.type === 'flow') && e.x >= x0 && e.x <= x1 && e.y >= y0 && e.y <= y1).map((e) => e.id)); },
      cancel: () => box.remove(),
    };
  }

  // Palette: click to pick a tool, or drag a stock or converter straight onto the canvas.
  document.querySelectorAll('[data-tool]').forEach((b) => {
    const kind = b.dataset.tool; let dragged = false;
    b.addEventListener('click', () => { if (!dragged) setTool(kind); dragged = false; });
    if (kind !== 'stock' && kind !== 'aux') return;
    b.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      dragged = false; let chip = null; b.setPointerCapture(ev.pointerId);
      const move = (e) => {
        if (!chip && Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) < 6) return;
        if (!chip) { chip = h('div', { class: `drag-chip ${kind}` }); document.body.append(chip); dragged = true; }
        chip.style.left = e.clientX + 'px'; chip.style.top = e.clientY + 'px';
      };
      const end = (e) => {
        b.removeEventListener('pointermove', move); b.removeEventListener('pointerup', end); b.removeEventListener('pointercancel', end);
        if (!chip) return; chip.remove();
        const a = area(), over = document.elementFromPoint(e.clientX, e.clientY);
        if (e.type === 'pointerup' && over && over.closest('#canvas') && e.clientX > a.left) { const q = world(e); addNode(kind, q[0], q[1]); }
        setTimeout(() => { dragged = false; }, 0);
      };
      b.addEventListener('pointermove', move); b.addEventListener('pointerup', end); b.addEventListener('pointercancel', end);
    });
  });

  const miniGo = (ev) => { const m = $('mini'), pt = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.getScreenCTM().inverse()), a = area(); view.x = a.width / 2 - pt.x * view.k; view.y = a.height / 2 - pt.y * view.k; look(); };
  $('mini').addEventListener('pointerdown', (ev) => { $('mini').setPointerCapture(ev.pointerId); miniGo(ev); });
  $('mini').addEventListener('pointermove', (ev) => { if (ev.buttons) miniGo(ev); });

  document.addEventListener('keydown', (ev) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName) && ev.target.type !== 'checkbox' && ev.target.type !== 'range';
    const k = ev.key.toLowerCase();
    if (typing) return;
    if ((ev.ctrlKey || ev.metaKey) && k === 'z') { ev.preventDefault(); if (ev.shiftKey) travel(redo, undo); else travel(undo, redo); return; }
    if ((ev.ctrlKey || ev.metaKey) && k === 'y') { ev.preventDefault(); travel(redo, undo); return; }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === 'Escape') { setTool('select'); select([]); }
    else if (onDiagram() || (ev.target !== canvas && ev.target !== document.body)) return;
    else if (ev.key === 'Delete' || ev.key === 'Backspace') { ev.preventDefault(); removeSelected(); }
    else if (ev.key.startsWith('Arrow') && sel.size) {
      ev.preventDefault(); const d = ev.shiftKey ? 20 : 4; remember();
      shift(new Set(sel), geometry(), { ArrowLeft: -d, ArrowRight: d }[ev.key] || 0, { ArrowUp: -d, ArrowDown: d }[ev.key] || 0).forEach(draw); overlay(); saveSoon();
    } else { const t = { v: 'select', s: 'stock', f: 'flow', c: 'aux', l: 'link' }[k]; if (t) setTool(t); }
  });

  /* ---------- numbers and time ---------- */

  function fmt(v) {
    if (v === undefined || !Number.isFinite(v)) return '–';
    const a = Math.abs(v);
    if (a >= 1000) return Math.round(v).toLocaleString('en-AU');
    if (a >= 100) return v.toFixed(0);
    if (a === 0) return '0';
    return String(+v.toPrecision(3));
  }
  function short(v) { const a = Math.abs(v); return a >= 1e6 ? +(v / 1e6).toPrecision(3) + 'M' : a >= 1e4 ? +(v / 1e3).toPrecision(3) + 'k' : fmt(v); }
  const inYears = () => M.sim.epoch !== undefined && M.sim.unitsPerYear > 0;
  const toX = (t) => (inYears() ? M.sim.epoch + t / M.sim.unitsPerYear : t);
  const xText = (x) => (inYears() ? x.toFixed(1) : `${M.sim.unit} ${+x.toFixed(1)}`);
  const seriesOf = (res, id) => { const i = res && res.at.get(id); return i === undefined || i === null ? null : res.series[i]; };

  function fill(id) { // level and number inside a stock box
    const g = dom.get(id), e = real(id); if (!g) return;
    const v = seriesOf(now, e.id), box = g.querySelector('.level'), t = g.querySelector('.val');
    if (!v) { t.textContent = ''; if (box) box.setAttribute('height', 0); return; }
    if (!v.top) { let m = 0; for (const x of v) if (x > m) m = x; v.top = m || 1; }
    t.textContent = short(v[week]);
    if (box) { const hh = 33 * clamp(v[week] / v.top, 0, 1); box.setAttribute('height', r1(hh)); box.setAttribute('y', r1(16.5 - hh)); }
  }
  function showTime() {
    for (const e of M.elements) if (e.type === 'stock') fill(e.id);
    for (const g of M.ghosts) if (byId.get(g.of).type === 'stock') fill(g.id);
    $('time').value = week; $('timeOut').textContent = now ? xText(toX(now.times[week])) : '';
    const out = document.querySelector('#inspector .now'); if (out && sel.size === 1) out.textContent = valueNow(real([...sel][0]));
    if (now) document.querySelectorAll('.chart').forEach((c) => c.cursor && c.cursor());
  }
  const valueNow = (e) => { const v = e && seriesOf(now, e.id); return v ? fmt(v[week]) : '–'; };

  let playing = 0;
  function play() {
    if (playing) { cancelAnimationFrame(playing); playing = 0; $('play').textContent = 'Play'; return; }
    if (!now) return;
    const last = now.times.length - 1, from = week >= last ? 0 : week, t0 = performance.now(), full = 14000;
    $('play').textContent = 'Pause';
    const tick = (t) => {
      week = Math.min(last, Math.round(from + (t - t0) / full * last)); showTime();
      if (week < last && now) playing = requestAnimationFrame(tick); else { playing = 0; $('play').textContent = 'Play'; }
    };
    playing = requestAnimationFrame(tick);
  }

  /* ---------- results ---------- */

  function showResults() {
    $('time').max = now ? now.times.length - 1 : 0; $('time').disabled = $('play').disabled = $('pin').disabled = $('saveCsv').disabled = !now;
    showTime(); kpis(); drawCharts(); showTime();
  }
  /* Ten-year totals: 2018 to 2028, as in the published study, or July 2026 to
     June 2036 for the calibrated model. */
  function tenYear(res) {
    if (!res || !inYears()) return null;
    const w = span().map((y) => (y - M.sim.epoch) * M.sim.unitsPerYear), last = res.times[res.times.length - 1];
    if (w[0] < res.times[0] || w[1] > last) return null;
    const diff = (arr) => E.at(res.times, arr, w[1]) - E.at(res.times, arr, w[0]);
    const flows = ['distressed_attempts', 'black_hole_attempts', 'spontaneous_suicide_attempts'].map((f) => res.at.get(f));
    const d = seriesOf(res, 'Suicide_deaths');
    if (flows.some((i) => i === undefined || !res.totals[i]) || !d) return null;
    return { attempts: flows.reduce((sum, i) => sum + diff(res.totals[i]), 0), deaths: diff(d) };
  }
  function kpis() {
    const a = tenYear(now), b = tenYear(base);
    if (!a) { $('kpis').replaceChildren(); return; }
    const one = (name, key) => {
      const d = b ? a[key] - b[key] : 0, small = Math.abs(d) < 0.5;
      return h('div', { class: 'kpi' }, h('span', {}, name), h('b', {}, Math.round(a[key]).toLocaleString('en-AU')),
        b ? h('span', {}, small ? 'Same as the comparison' : `${d > 0 ? '+' : '−'}${Math.round(Math.abs(d)).toLocaleString('en-AU')} (${d > 0 ? '+' : '−'}${Math.abs(d / b[key] * 100).toFixed(1)}%)`) : null);
    };
    $('kpis').replaceChildren(one(`Suicide attempts, ${spanText()}`, 'attempts'), one(`Suicide deaths, ${spanText()}`, 'deaths'));
  }

  function drawCharts() {
    $('charts').replaceChildren(...charts.map((id, i) => {
      const pick = h('select', { 'aria-label': `Variable in chart ${i + 1}`, onchange: (ev) => { charts[i] = ev.target.value; drawCharts(); showTime(); } }, h('option', { value: '@selected' }, 'Selected element'));
      for (const [type, name] of [['stock', 'Stocks'], ['flow', 'Flows'], ['aux', 'Converters']]) pick.append(h('optgroup', { label: name }, M.elements.filter((e) => e.type === type).map((e) => h('option', { value: e.id }, title(e))).sort((x, y) => x.textContent.localeCompare(y.textContent))));
      const first = [...sel][0], e = id === '@selected' ? (sel.size === 1 ? real(first) : null) : byId.get(id);
      pick.value = id === '@selected' || !e ? '@selected' : id;
      if (id === '@selected' && e) pick.options[0].textContent = `Selected: ${title(e)}`;
      const card = h('div', { class: 'chart' }, pick);
      requestAnimationFrame(() => plot(card, e));
      return card;
    }));
  }
  function ticks(lo, hi, n) {
    const raw = (hi - lo) / n, p = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= raw * 0.999);
    const out = []; for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toPrecision(12)); return out;
  }
  function plot(card, e) {
    if (!card.isConnected) return;
    const W = Math.max(160, card.clientWidth), H = 124, L = 46, R = 10, T = 10, B = 20;
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': e ? `${title(e)} over time` : 'Empty chart' }); card.append(svg);
    const a = e && seriesOf(now, e.id), b = e && seriesOf(base, e.id);
    if (!a) { const t = s('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }); t.textContent = e ? 'Run the model to see this' : 'Select an element on the canvas'; svg.append(t); return; }
    let lo = Infinity, hi = -Infinity;
    for (const arr of [a, b]) if (arr) for (const v of arr) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (lo > 0 && lo < 0.5 * hi) lo = 0; if (hi < 0 && hi > 0.5 * lo) hi = 0;
    if (hi - lo < 1e-9 * Math.max(1, Math.abs(hi))) { const p = Math.abs(hi) * 0.1 || 1; lo -= p; hi += p; }
    const x0 = toX(now.times[0]), x1 = toX(now.times[now.times.length - 1]);
    const X = (v) => L + (v - x0) / (x1 - x0) * (W - L - R), Y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
    for (const v of ticks(lo, hi, 3)) { const t = s('text', { x: L - 6, y: Y(v) + 3.5, 'text-anchor': 'end' }); t.textContent = short(v); svg.append(s('line', { class: 'grid', x1: L, x2: W - R, y1: Y(v), y2: Y(v) }), t); }
    for (const v of ticks(x0, x1, W > 330 ? 5 : 3)) { const t = s('text', { x: X(v), y: H - 5, 'text-anchor': 'middle' }); t.textContent = inYears() ? v.toFixed(v % 1 ? 1 : 0) : v; svg.append(t); }
    const path = (res, arr) => { let d = ''; const st = Math.max(1, Math.floor(arr.length / W)); for (let i = 0; i < arr.length; i += st) { const x = toX(res.times[i]); if (x <= x1) d += (d ? 'L' : 'M') + r1(X(x)) + ' ' + r1(Y(arr[i])); } return d; };
    if (b) svg.append(s('path', { class: 'base', d: path(base, b) }));
    svg.append(s('path', { class: 'now', d: path(now, a) }));
    const cur = s('line', { class: 'cursor', y1: T, y2: H - B }), cross = s('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' });
    svg.append(cur, cross);
    card.cursor = () => { const x = r1(X(toX(now.times[Math.min(week, now.times.length - 1)]))); cur.setAttribute('x1', x); cur.setAttribute('x2', x); }; card.cursor();
    const tip = h('div', { class: 'tip', hidden: true }); card.append(tip);
    svg.addEventListener('pointermove', (ev) => {
      const box = svg.getBoundingClientRect(), i = clamp(Math.round((ev.clientX - box.left - L) / (box.width - L - R) * (now.times.length - 1)), 0, now.times.length - 1), x = r1(X(toX(now.times[i])));
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      tip.hidden = false; tip.replaceChildren(h('b', {}, xText(toX(now.times[i]))), h('br'), `This run: ${fmt(a[i])}`, ...(b ? [h('br'), `${$('baseName').textContent}: ${fmt(E.at(base.times, b, now.times[i]))}`] : []));
      tip.style.left = clamp(x + 10, 0, Math.max(0, W - tip.offsetWidth)) + 'px';
      if (x + 10 + tip.offsetWidth > W) tip.style.left = Math.max(0, x - tip.offsetWidth - 10) + 'px';
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  }

  /* ---------- left panel ---------- */

  const NAMES = {
    Community_Support_Program_Off_On: 'Community support programs', Infrastructure_Spend_Off_On: 'Community infrastructure spending',
    Non_Sec_Service_Capacity_Increases_Off_On: 'More non-secondary service staff', Sec_Service_Capacity_Increases_Off_On: 'More secondary service places',
    Hosp_Staff_Training_Off_On: 'Hospital staff and training', Grow_assessment_capacity_Off_On: 'Assessment capacity growth',
    GP_GK_Training_Off_On: 'GP and gatekeeper training', Headspace_for_young_people_on_off: 'Headspace for young people',
    Sub_acute_community_Mx_of_severe_persistant_mental_disorder_on_off: 'Sub-acute community management', Online_technology_enabled_care_on_off: 'Online and technology-enabled care',
    Suicide_helpline_and_call_back_service_on_off: 'Suicide helpline and call-back', Mental_Health_Hospital_to_Home_service_on_off: 'Hospital to Home service',
    Drain_Black_Hole_On_Off: 'Re-engage people lost to services', Post_suicide_attempt_assertive_aftercare_Off_On: 'Assertive aftercare after an attempt',
  };
  const ASSUMPTIONS = ['Incidence_vulnerable_pa', 'Distressed_pa', 'Attempts_pa_among_distressed_population', 'Lethality_of_Attempt', 'Black_hole_mpr', 'Mental_disorder_diagnosis_pa', 'nonsecondary_MHS_staff', 'Assessment_capacity_pw', 'non_sec_service_req_per_patient', 'Non_sec_Service_Interval'];
  const tidy = (v) => String(+(+v).toPrecision(6));
  const rangeText = (e) => `${tidy(e.range[0])} to ${tidy(e.range[1])}`;
  // For switches that share a section, only the settings that belong to them.
  const OWN = {
    Non_Sec_Service_Capacity_Increases_Off_On: ['Week_to_Start_non_sec_Service_Capacity_Increases', 'Extra_Non_sec_practitioners_pa'],
    Sec_Service_Capacity_Increases_Off_On: ['Week_to_Start_Sec_Service_Capacity_Increases', 'Extra_Sec_places_pa'],
  };
  // Policies with a price, and their place on policies.html.
  const COSTS = {
    Sec_Service_Capacity_Increases_Off_On: 'beds', Non_Sec_Service_Capacity_Increases_Off_On: 'staff', Online_technology_enabled_care_on_off: 'online', Drain_Black_Hole_On_Off: 'reengage',
    Headspace_for_young_people_on_off: 'headspace', Post_suicide_attempt_assertive_aftercare_Off_On: 'aftercare', Mental_Health_Hospital_to_Home_service_on_off: 'hospital-to-home',
    Suicide_helpline_and_call_back_service_on_off: 'helpline', GP_GK_Training_Off_On: 'gp-training', Sub_acute_community_Mx_of_severe_persistant_mental_disorder_on_off: 'sub-acute',
  };
  const openLevers = new Set();

  function param(e) {
    return h('label', { class: 'param' }, h('span', {}, title(e), e.range ? h('small', {}, `Range ${rangeText(e)}`) : null), h('input', { type: 'number', step: 'any', value: tidy(e.eqn), onchange: (ev) => setValue(e, ev.target.value) }));
  }
  function levers() {
    const box = $('levers'), top = box.parentElement.scrollTop, switches = M.elements.filter(isSwitch), out = [];
    if (switches.length) {
      const on = switches.filter((e) => +e.eqn === 1).length;
      out.push(h('h2', {}, 'Policies'), h('p', {}, `Switch a policy on to see its effect. ${on ? `${on} of ${switches.length} on.` : `All are off in the ${VERSIONS[version].word} model.`}${version === 2026 ? ' Each starts in July 2026 at the strength of the original model.' : ''}`));
    }
    for (const e of switches) {
      const frame = M.frames.find((f) => f.members.includes(e.id));
      const settings = (OWN[e.id] || (frame ? frame.members : [])).map((id) => byId.get(id)).filter((o) => o && o !== e && isConst(o) && !isSwitch(o));
      const open = openLevers.has(e.id), id = 'sw-' + e.id;
      const list = settings.map(param);
      if (e.id === 'Sec_Service_Capacity_Increases_Off_On' && byId.has('Flow_31')) {
        const f = byId.get('Flow_31'), m = /^\((.*)\)\/52$/.exec(f.eqn);
        list.push(h('label', { class: 'param' }, h('span', {}, 'Read places as yearly (divide by 52). Unticked, this many are added each week, as in the STELLA file'),
          h('input', { type: 'checkbox', checked: !!m, onchange: () => setEquation(f, 'eqn', m ? m[1] : `(${f.eqn})/52`) })));
      }
      out.push(h('div', { class: 'lever' },
        h('div', { class: 'row' }, h('input', { type: 'checkbox', class: 'switch', role: 'switch', id, checked: +e.eqn === 1, onchange: () => setValue(e, 1 - +e.eqn) }),
          h('label', { class: 'name', for: id }, NAMES[e.id] || title(e)),
          canTrace() ? h('button', { type: 'button', class: 'more', 'aria-pressed': String(detail === 'paths' && policy === e.id), 'aria-label': `Show the path of ${NAMES[e.id] || title(e)}`, title: 'Show how this policy works through the system', onclick: () => openPath(e.id) }, 'Path') : null,
          h('button', { type: 'button', class: 'more', 'aria-expanded': String(open), 'aria-label': `Settings for ${NAMES[e.id] || title(e)}`, onclick: () => { if (open) openLevers.delete(e.id); else openLevers.add(e.id); levers(); } }, open ? '−' : '+')),
        open ? h('div', { class: 'params' }, list, h('button', { type: 'button', onclick: () => go(e.id) }, 'Show on the canvas'), COSTS[e.id] ? h('a', { class: 'cost-link', href: `policies.html#${COSTS[e.id]}` }, 'What it costs') : null) : null));
    }
    const base0 = ASSUMPTIONS.map((id) => byId.get(id)).filter((e) => e && /^\s*[\d.]+\s*$/.test(e.eqn));
    if (base0.length) out.push(h('h3', {}, 'Main assumptions'), h('div', { class: 'params', style: 'display:grid;gap:7px' }, base0.map(param)));
    if (!out.length) out.push(h('h2', {}, 'Build a model'), h('p', {}, 'Drag a stock onto the canvas, then draw a flow into it. Give the flow an equation and press Run.'), h('p', {}, 'A converter whose name ends in "Off_On" and whose value is 0 or 1 appears here as a switch.'));
    box.replaceChildren(...out); box.parentElement.scrollTop = top;
  }

  /* ---------- inspector ---------- */

  function field(name, input, wrapTag) { return h(wrapTag || 'label', { class: 'field' }, h('span', {}, name), input); }
  function chip(id, onclick, cls) { return h('button', { type: 'button', class: cls || '', onclick }, title(byId.get(id))); }

  function inspector() {
    const box = $('inspector');
    if (detail === 'paths' && !sel.size) return pathPanel(box);
    if (sel.size !== 1) {
      const many = sel.size > 1;
      box.replaceChildren(h('h2', {}, many ? `${sel.size} items selected` : 'Nothing selected'), h('p', {}, many ? 'Drag any of them to move them together.' : 'Select a box, pipe or circle to see its equation, change it, and follow what drives it.'),
        ...(many ? [h('button', { type: 'button', class: 'danger', onclick: removeSelected }, 'Delete these')] : [
          h('p', {}, 'Boxes are stocks: groups of people or resources that build up over time.'), h('p', {}, 'Pipes are flows: they move people into, out of and between stocks each week.'), h('p', {}, 'Circles are converters: assumptions, formulas and graph functions. Dashed ones are ghosts, copies of an element that lives elsewhere.')]));
      return;
    }
    const id = [...sel][0], link = linkById.get(id);
    if (link) {
      box.replaceChildren(h('h2', {}, 'Connector'), h('p', {}, `${title(real(link.from))} affects ${title(byId.get(link.to))}. Drag the yellow handle to bend it.`),
        h('div', { class: 'chips' }, chip(real(link.from).id, () => go(real(link.from).id)), chip(link.to, () => go(link.to))), h('button', { type: 'button', class: 'danger', onclick: removeSelected }, 'Delete connector'));
      return;
    }
    const e = real(id), ghost = ghostById.has(id), src = byId.get(srcOf.get(e.id)), out = [];
    const main = e.type === 'flow' && src && src.conveyor !== undefined && !e.leak;
    const kind = { stock: e.conveyor !== undefined ? 'Conveyor stock' : 'Stock', flow: 'Flow', aux: isSwitch(e) ? 'Policy switch' : isConst(e) ? 'Constant' : e.gf ? 'Graph function' : 'Converter' }[e.type];
    out.push(h('h2', {}, title(e)), h('p', { class: 'kind' }, kind + (e.hidden ? ', calculated in the background' : ghost ? ', shown here as a ghost' : '')));
    if (detail === 'paths') out.unshift(h('button', { type: 'button', style: 'margin-bottom:12px', onclick: () => { select([]); if (fromDiagram) { onModel = fromDiagram = false; showTrace(); } } }, '← Back to the policy path'));
    out.push(field('Value at the time shown', h('div', { class: 'now' }, valueNow(e)), 'div'));
    check.errors.filter((x) => x.id === e.id).forEach((x) => out.push(h('p', { class: 'err' }, x.message)));
    out.push(field('Name', h('input', { type: 'text', value: e.name, onchange: (ev) => rename(e, ev.target.value) })));

    if (main) out.push(h('p', {}, `This is the main outflow of ${title(src)}. It releases whoever reaches the end of the conveyor, so it has no equation.`));
    else {
      const area1 = h('textarea', { rows: Math.min(8, 2 + Math.floor(e.eqn.length / 34)), spellcheck: false, onchange: (ev) => setEquation(e, 'eqn', ev.target.value.trim() || '0') }); area1.value = e.eqn;
      out.push(field({ stock: 'Starting value', flow: e.leak ? 'Leak: share leaving over the whole transit (0 to 1)' : `Equation (per ${M.sim.unit})`, aux: e.gf ? 'Input to the graph' : 'Equation' }[e.type], area1));
      if (isConst(e) && !isSwitch(e)) {
        const v = +e.eqn, top = e.range ? Math.max(v, e.range[1]) : Math.max(1, Math.abs(v) * 2), lo = e.range ? Math.min(v, e.range[0]) : v < 0 ? -top : 0;
        out.push(h('input', { type: 'range', min: String(lo), max: String(top), step: String(+((top - Math.max(0, lo)) / 200).toPrecision(2)), value: String(v), 'aria-label': `Value of ${title(e)}`, style: 'width:100%;margin-bottom:12px',
          oninput: (ev) => { area1.value = ev.target.value; }, onchange: (ev) => setValue(e, ev.target.value) }));
      }
      if (e.range) out.push(h('p', {}, `Uncertainty range: ${rangeText(e)}.`));
      if (isSwitch(e)) out.push(h('label', { class: 'check', style: 'margin-bottom:12px' }, h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: +e.eqn === 1, onchange: () => setValue(e, 1 - +e.eqn) }), 'Policy is on'));
      const drawn = M.links.filter((l) => l.to === e.id).map((l) => real(l.from).id), deps = new Set([...(check.deps[e.id] || []), ...drawn]);
      if (deps.size) out.push(field('Depends on (click to insert)', h('div', { class: 'chips' }, [...deps].map((d) => chip(d, () => {
        const at = area1.selectionStart, name = byId.get(d).name; area1.setRangeText(name, at, area1.selectionEnd, 'end'); area1.focus();
      }, (check.deps[e.id] || []).includes(d) ? '' : 'unused'))), 'div'));
    }

    if (e.type === 'stock') {
      const conveyor = e.conveyor !== undefined;
      out.push(field('Behaviour', h('select', { onchange: (ev) => {
        remember();
        if (ev.target.value === 'conveyor') { e.conveyor = '1'; e.outflows.forEach((f, i) => { if (i) byId.get(f).leak = true; else delete byId.get(f).leak; }); } else { delete e.conveyor; e.outflows.forEach((f) => { delete byId.get(f).leak; }); }
        refresh();
      } }, h('option', { value: 'reservoir', selected: !conveyor }, 'Reservoir: mixes and drains'), h('option', { value: 'conveyor', selected: conveyor }, 'Conveyor: fixed transit time'))));
      if (conveyor) out.push(field(`Transit time (${M.sim.unit}s)`, h('input', { type: 'text', value: e.conveyor, onchange: (ev) => setEquation(e, 'conveyor', ev.target.value.trim() || '1') })));
      if (conveyor && e.fill) out.push(h('p', {}, 'Starts with what was already in transit in July 2026. If you change the starting value, that content is scaled to match. If you change the transit time, it is spread evenly.'));
      if (e.set) out.push(h('p', {}, `Brought into line with the population projection each year: ${e.set.map(([t, v]) => `${Math.floor(toX(t))}: ${v.toLocaleString('en-AU')}`).join(', ')}.`));
      if (e.inflows.length) out.push(field('Flows in', h('div', { class: 'chips' }, e.inflows.map((f) => chip(f, () => go(f)))), 'div'));
      if (e.outflows.length) out.push(field(e.outflows.length > 1 ? 'Flows out, first served first' : 'Flows out', h('div', {}, e.outflows.map((f, i) => h('div', { class: 'order' }, chip(f, () => go(f)),
        i ? h('button', { type: 'button', 'aria-label': `Move ${title(byId.get(f))} up`, onclick: () => { remember(); e.outflows.splice(i - 1, 0, e.outflows.splice(i, 1)[0]); inspector(); changed(); } }, '↑') : null))), 'div'));
    }
    if (e.type === 'flow') {
      const dst = byId.get(dstOf.get(e.id));
      out.push(field('From and to', h('div', { class: 'chips' }, src ? chip(src.id, () => go(src.id)) : 'Outside the model', ' → ', dst ? chip(dst.id, () => go(dst.id)) : 'Outside the model'), 'div'));
      if (src && src.conveyor !== undefined) out.push(h('label', { class: 'check', style: 'margin-bottom:12px' }, h('input', { type: 'checkbox', checked: !!e.leak, onchange: () => { remember(); if (e.leak) delete e.leak; else e.leak = true; refresh(); } }), 'Leaks out along the way'));
    }
    if (e.type !== 'stock' && !main && !isSwitch(e)) out.push(...graphEditor(e));

    const users = M.elements.filter((o) => (check.deps[o.id] || []).includes(e.id));
    if (users.length) out.push(field('Used by', h('div', { class: 'chips' }, users.map((o) => chip(o.id, () => go(o.id)))), 'div'));
    if (e.doc) out.push(field('Notes', h('p', {}, e.doc), 'div'));
    out.push(h('div', { class: 'chips' },
      ghost ? (e.hidden ? null : h('button', { type: 'button', onclick: () => go(e.id) }, 'Go to the original')) : h('button', { type: 'button', onclick: () => { remember(); const a = area(), g = { id: newId('g'), of: e.id, x: r1(e.hidden ? (a.width / 2 - view.x) / view.k : e.x + 70), y: r1(e.hidden ? (a.height / 2 - view.y) / view.k : e.y + 50) }; M.ghosts.push(g); index(); drawNode(g); select([g.id]); saveSoon(); } }, e.hidden ? 'Show on the canvas' : 'Make a ghost'),
      h('button', { type: 'button', class: 'danger', onclick: removeSelected }, ghost ? 'Delete ghost' : 'Delete')));
    const pane = box.parentElement, same = box.dataset.for === id, top = pane.scrollTop;
    box.dataset.for = id; box.replaceChildren(...out); pane.scrollTop = same ? top : 0;
  }

  /* Graph function: drag its points up and down. */
  function graphEditor(e) {
    if (!e.gf) return isConst(e) ? [] : [h('button', { type: 'button', style: 'margin-bottom:12px', onclick: () => { remember(); e.gf = { x0: 0, x1: 100, y0: 0, y1: 100, y: Array.from({ length: 11 }, (_, i) => i * 10) }; draw(e.id); inspector(); changed(); } }, 'Add a graph function')];
    const g = e.gf, W = 268, H = 170, P = 12, n = g.y.length, svg = s('svg', { class: 'gf', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Graph function. The point values are listed below' });
    const X = (i) => P + i / (n - 1) * (W - 2 * P), Y = (v) => H - P - (v - g.y0) / (g.y1 - g.y0 || 1) * (H - 2 * P);
    const line = s('path', {}), dots = g.y.map((v, i) => s('circle', { r: 6, cx: X(i), cy: Y(v) })), values = h('textarea', { rows: 3, 'aria-label': 'Point values', onchange: (ev) => {
      const y = ev.target.value.split(/[\s,;]+/).filter(Boolean).map(Number);
      if (y.length < 2 || y.some((v) => !Number.isFinite(v))) { toast('Enter at least two numbers, separated by commas'); return inspector(); }
      remember(); g.y = y; g.y0 = Math.min(g.y0, ...y); g.y1 = Math.max(g.y1, ...y); inspector(); changed();
    } });
    const redraw = () => { line.setAttribute('d', 'M' + g.y.map((v, i) => `${r1(X(i))} ${r1(Y(v))}`).join('L')); dots.forEach((d, i) => d.setAttribute('cy', Y(g.y[i]))); values.value = g.y.join(', '); };
    redraw(); svg.append(line, ...dots);
    let grab = -1, before;
    svg.addEventListener('pointerdown', (ev) => { const b = svg.getBoundingClientRect(); grab = clamp(Math.round(((ev.clientX - b.left) / b.width * W - P) / (W - 2 * P) * (n - 1)), 0, n - 1); before = JSON.stringify(M); svg.setPointerCapture(ev.pointerId); drag(ev); });
    const drag = (ev) => { if (grab < 0) return; const b = svg.getBoundingClientRect(), v = g.y0 + (H - P - (ev.clientY - b.top) / b.height * H) / (H - 2 * P) * (g.y1 - g.y0); g.y[grab] = +clamp(v, g.y0, g.y1).toPrecision(4); redraw(); };
    svg.addEventListener('pointermove', drag);
    svg.addEventListener('pointerup', () => { if (grab < 0) return; grab = -1; pushPast(before); changed(); });
    svg.addEventListener('pointercancel', () => { if (grab < 0) return; grab = -1; pushPast(before); changed(); });
    const limit = (name, k) => field(name, h('input', { type: 'number', step: 'any', value: String(g[k]), onchange: (ev) => {
      const v = +ev.target.value, t = { ...g, [k]: v };
      if (ev.target.value === '' || t.x1 <= t.x0 || t.y1 <= t.y0) { toast('The end of a range has to be above its start'); return inspector(); }
      remember(); g[k] = v; inspector(); changed();
    } }));
    return [field('Graph: drag the points', svg, 'div'), h('div', { class: 'pair' }, limit('Input from', 'x0'), limit('Input to', 'x1'), limit('Output from', 'y0'), limit('Output to', 'y1')), field('Points', values),
      h('button', { type: 'button', style: 'margin-bottom:12px', onclick: () => { remember(); delete e.gf; draw(e.id); inspector(); changed(); } }, 'Remove the graph')];
  }

  /* ---------- policy paths ---------- */

  /* How a policy reaches suicide attempts and deaths. The route comes from the
     equations and pipes of the model on screen; the changes come from running
     that model with the policy off and on. */
  const ATTEMPTS = 'Suicide_Attempts', DEATHS = 'Suicides_Deaths_pw';
  let policy = null, onModel = false, fromDiagram = false, trace = null, ranking = null, traceJob = 0, tracing = null; // tracing: the policy being worked out now
  const traces = new Map();
  const canTrace = () => byId.has(ATTEMPTS) && byId.has(DEATHS) && M.elements.some(isSwitch);
  const onDiagram = () => detail === 'paths' && !onModel;
  const policyName = (id) => NAMES[id] || title(byId.get(id));
  function stepName(e) {
    if (isSwitch(e)) return policyName(e.id);
    if (e.type !== 'flow' || !/^Flow_\d+$/.test(e.name) || e.label && !/^Flow \d+$/.test(e.label)) return title(e);
    const end = (id) => id && title(byId.get(id)).split('/')[0].trim(), a = end(srcOf.get(e.id)), b = end(dstOf.get(e.id));
    return a && b ? `${a} to ${b}` : b ? `Added to ${b}` : a ? `Leaving ${a}` : title(e);
  }

  /* id -> ids it acts on directly. */
  function influence() {
    const next = new Map(M.elements.map((e) => [e.id, new Set()]));
    for (const e of M.elements) for (const d of check.deps[e.id] || []) if (e.type !== 'stock') next.get(d).add(e.id);
    for (const e of M.elements) {
      if (e.type !== 'stock') continue;
      const main = e.conveyor !== undefined && e.outflows.find((f) => !byId.get(f).leak);
      e.inflows.forEach((f) => next.get(f).add(e.id));
      for (const f of e.outflows) {
        next.get(e.id).add(f);
        if (e.conveyor === undefined) next.get(f).add(e.id); // draining a stock lowers it
        else if (main && f !== main) next.get(f).add(main); // what leaks out cannot reach the end
      }
    }
    return next;
  }
  /* Stocks that people move through, as opposed to staff, beds or training. */
  function peopleStocks() {
    const seen = new Set([ATTEMPTS]), todo = [ATTEMPTS];
    while (todo.length) {
      const st = byId.get(todo.pop());
      for (const f of [...st.inflows, ...st.outflows]) for (const o of [srcOf.get(f), dstOf.get(f)]) if (o && !seen.has(o)) { seen.add(o); todo.push(o); }
    }
    return seen;
  }

  function findRoutes(id, moved) {
    const next = influence(), people = peopleStocks();
    const moving = (f) => byId.get(f).type === 'flow' && (people.has(srcOf.get(f)) || people.has(dstOf.get(f)));
    const edges = new Map(), entries = new Set();
    const add = (list) => { for (let i = 1; i < list.length; i++) edges.set(list[i - 1] + '>' + list[i], [list[i - 1], list[i]]); };
    // From the switch, through its own mechanism, to the first flows of people.
    let budget = 4000;
    const walk = (at, list) => {
      if (budget-- < 0) return;
      for (const n of next.get(at)) {
        if (list.includes(n) || !moved(n)) continue;
        if (moving(n)) { add([...list, n]); entries.add(n); } else if (!people.has(n)) walk(n, [...list, n]);
      }
    };
    walk(id, [id]);
    if (!entries.size) { // it reaches no flow of people: show how far it gets
      const seen = new Set([id]), queue = [id];
      while (queue.length) { const at = queue.shift(); for (const n of next.get(at)) if (moved(n)) { add([at, n]); if (!seen.has(n)) { seen.add(n); queue.push(n); } } }
    }
    // From each of those flows, the shortest route on to each source of attempts.
    const sources = byId.get(ATTEMPTS).inflows, end = [ATTEMPTS, DEATHS];
    const shortest = (from, to) => {
      const back = new Map([[from, null]]), queue = [from];
      while (queue.length) {
        const at = queue.shift();
        if (at === to) { const out = []; for (let k = at; k; k = back.get(k)) out.unshift(k); return out; }
        for (const n of next.get(at)) if (!back.has(n) && moved(n) && !end.includes(n) && (n === to || !sources.includes(n))) { back.set(n, at); queue.push(n); }
      }
      return null;
    };
    for (const e of entries) {
      if (e === DEATHS) continue;
      if (sources.includes(e)) add([e, ...end]);
      else if (next.get(e).has(DEATHS)) add([e, DEATHS]);
      else for (const t of sources) {
        if (t === 'spontaneous_suicide_attempts') continue; // follows the size of the whole population only
        const r = shortest(e, t); if (r) add([...r, ...end]);
      }
    }
    return { edges: [...edges.values()], entries: [...entries] };
  }

  function withSwitch(id, on) { const m = clone(M); m.elements.find((e) => e.id === id).eqn = on ? '1' : '0'; return m; }
  function average(res, id) { // over the study window, or the whole run
    const v = seriesOf(res, id), w = tenYear(res) ? span().map((y) => (y - M.sim.epoch) * M.sim.unitsPerYear) : [-Infinity, Infinity];
    let sum = 0, n = 0; res.times.forEach((t, i) => { if (t >= w[0] && t <= w[1]) { sum += v[i]; n++; } });
    return sum / n;
  }
  function openPath(id) { policy = id; if (sel.size) select([]); if (detail === 'paths') tracePolicy(); else setDetail('paths'); }
  function tracePolicy() {
    const list = M.elements.filter(isSwitch);
    if (!list.some((e) => e.id === policy)) policy = list[0].id;
    levers();
    if (check.errors.length) { trace = null; showErrors(); showTrace(); return; }
    if (traces.has(policy)) { trace = traces.get(policy); showTrace(); return; }
    trace = null; showTrace();
    if (tracing === policy) return;
    stop('trace'); tracing = policy;
    const id = policy, mine = ++traceJob, got = {};
    for (const on of [false, true]) simulate(withSwitch(id, on), (msg) => {
      if (mine !== traceJob) return;
      if (detail !== 'paths' || msg.error) tracing = null;
      if (detail !== 'paths') return;
      if (msg.error) { status(msg.error.message, msg.error.id); return; }
      got[on] = wrap(msg.result);
      if (!got.true || !got.false) return;
      const change = new Map(M.elements.map((e) => {
        const a = average(got.false, e.id), b = average(got.true, e.id), scale = Math.max(Math.abs(a), Math.abs(b));
        return [e.id, { from: a, to: b, rel: Math.abs(b - a) <= 1e-9 * Math.max(1, scale) ? 0 : Math.abs(a) < 1e-9 ? Infinity : (b - a) / Math.abs(a) }];
      }));
      const found = findRoutes(id, (n) => Math.abs(change.get(n).rel) > 1e-5);
      trace = { id, change, ...found, nodes: new Set([id, ...found.edges.flat()]), totals: [tenYear(got.false), tenYear(got.true)] };
      tracing = null; traces.set(id, trace); showTrace();
    }, 'trace');
  }
  function deltaText(c) {
    if (!c || Math.abs(c.rel) < 5e-4) return 'little change';
    if (c.rel === Infinity) return '▲ from zero';
    const p = Math.abs(c.rel) * 100;
    return `${c.rel > 0 ? '▲' : '▼'} ${p >= 10 ? Math.round(p) : p.toFixed(1)}%`;
  }
  const deltaClass = (c) => (!c || Math.abs(c.rel) < 5e-4 ? 'flat' : c.rel > 0 ? 'up' : 'down');

  function showDiagram() { $('canvas').classList.toggle('diagram', onDiagram()); $('canvas').parentElement.classList.toggle('diagramming', onDiagram()); $('canvas').classList.toggle('tracing', detail === 'paths' && onModel); }
  function showTrace() {
    showDiagram(); drawAll(); drawDiagram(); drawJumps(); inspector();
    if (trace) framePath();
  }

  /* On the model: mark what the path uses, and tint whatever else moves. */
  function onTrace(id, el) {
    if (!trace || detail !== 'paths') return;
    const l = linkById.get(id), e = l ? null : real(id);
    if (l) { if (trace.edges.some(([a, b]) => b === l.to && a === real(l.from).id)) el.classList.add('onpath'); return; }
    if (!e) return;
    const ghost = ghostById.has(id), c = trace.change.get(e.id);
    const used = trace.nodes.has(e.id) && (!ghost || M.links.some((k) => k.from === id && trace.edges.some(([a, b]) => a === e.id && b === k.to)));
    if (!used) { if (c && Math.abs(c.rel) >= 0.01) el.classList.add('ripple', deltaClass(c)); return; }
    el.classList.add('onpath', deltaClass(c));
    if (e.id === trace.id) return;
    const host = e.type === 'flow' && !ghost ? el.querySelector('.valve') : el, t = s('text', { class: 'delta', x: halfSize(e)[0] + 3, y: -15 });
    t.textContent = deltaText(c); host.append(t);
  }
  /* Where the original drawing jumps to a ghost, or through something kept off
     the canvas, a dashed line joins the two places. */
  function drawJumps() {
    const box = $('jumps'); box.replaceChildren(); if (!trace || !onModel || detail !== 'paths') return;
    const line = (a, b) => box.append(s('path', { d: `M${a.x} ${a.y}Q${(a.x + b.x) / 2 + (b.y - a.y) * 0.08} ${(a.y + b.y) / 2 - (b.x - a.x) * 0.08} ${b.x} ${b.y}` }));
    const done = new Set();
    for (const [a, b] of trace.edges) {
      const from = byId.get(a), to = byId.get(b), l = M.links.find((k) => k.to === b && real(k.from).id === a);
      if (l && ghostById.has(l.from) && !from.hidden) line(from, ghostById.get(l.from));
      if (!from.hidden && to.hidden && !done.has(a + b)) { // step over the hidden part
        const seen = new Set([b]), queue = [b];
        while (queue.length) {
          const at = queue.shift();
          for (const [x, y] of trace.edges) {
            if (x !== at || seen.has(y)) continue; seen.add(y);
            const g = M.links.find((k) => k.to === y && real(k.from).id === at);
            if (g && ghostById.has(g.from)) line(from, ghostById.get(g.from)); else if (byId.get(y).hidden) queue.push(y); else line(from, byId.get(y));
          }
        }
      }
    }
  }
  function framePath() {
    if (!onModel) { const b = $('diagram').box; if (b) frameOn(b, 1.25); return; }
    const at = [...M.elements, ...M.ghosts].filter((e) => !e.hidden && trace.nodes.has(real(e.id).id) && dom.get(e.id).classList.contains('onpath'));
    const xs = at.map((e) => e.x), ys = at.map((e) => e.y), x = Math.min(...xs) - 90, y = Math.min(...ys) - 90;
    frameOn({ x, y, w: Math.max(...xs) - x + 110, h: Math.max(...ys) - y + 110 }, 1.3);
  }

  /* The diagram: one row per step, from the policy down to deaths. */
  const BOX = { w: 226, h: 40, gapX: 18, gapY: 20 };
  function layers(nodes, edges) {
    const out = new Map(nodes.map((n) => [n, []])); edges.forEach(([a, b]) => out.get(a).push(b));
    // Leave out edges that close a loop, then place each node below everything that leads to it.
    const state = new Map(), order = [], keep = [];
    const visit = (n) => { state.set(n, 1); for (const m of out.get(n)) { if (state.get(m) === 1) continue; keep.push([n, m]); if (!state.has(m)) visit(m); } state.set(n, 2); order.unshift(n); };
    nodes.forEach((n) => { if (!state.has(n)) visit(n); });
    const depth = new Map(nodes.map((n) => [n, 0]));
    order.forEach((n) => keep.forEach(([a, b]) => { if (a === n) depth.set(b, Math.max(depth.get(b), depth.get(a) + 1)); }));
    return depth;
  }
  function drawDiagram() {
    const box = $('diagram'); box.replaceChildren(); box.box = null; if (!trace) return;
    const nodes = [...trace.nodes], depth = layers(nodes, trace.edges), rows = [];
    const cells = new Map(); // node, or a bend point where an edge crosses a row
    const cell = (key, row, w) => { const c = { key, row, w, up: [], down: [] }; cells.set(key, c); (rows[row] = rows[row] || []).push(c); return c; };
    nodes.forEach((n) => cell(n, depth.get(n), BOX.w));
    const lines = trace.edges.map(([a, b]) => {
      const r0 = depth.get(a), r1x = depth.get(b), chain = [cells.get(a)];
      for (let r = r0 + 1; r < r1x; r++) chain.push(cell(`${a}>${b}@${r}`, r, 12));
      chain.push(cells.get(b));
      for (let i = 1; i < chain.length; i++) if (chain[i].row > chain[i - 1].row) { chain[i].up.push(chain[i - 1]); chain[i - 1].down.push(chain[i]); }
      return chain;
    });
    const spread = (row) => { let x = 0; row.forEach((c) => { c.x = x + c.w / 2; x += c.w + BOX.gapX; }); const mid = (x - BOX.gapX) / 2; row.forEach((c) => { c.x -= mid; }); };
    rows.forEach(spread);
    const mean = (list, own) => (list.length ? list.reduce((sum, c) => sum + c.x, 0) / list.length : own);
    for (let pass = 0; pass < 12; pass++) {
      const down = pass % 2 === 0;
      (down ? rows : rows.slice().reverse()).forEach((row) => { row.forEach((c) => { c.want = mean(down ? c.up : c.down, c.x); }); row.sort((a, b) => a.want - b.want); spread(row); });
    }
    for (let pass = 0; pass < 30; pass++) { // pull towards neighbours, keeping order and gaps
      for (const row of rows) {
        row.forEach((c) => { c.x += 0.5 * (mean([...c.up, ...c.down], c.x) - c.x); });
        for (let k = 0; k < 4; k++) for (let i = 1; i < row.length; i++) { const a = row[i - 1], b = row[i], short = (a.w + b.w) / 2 + BOX.gapX - (b.x - a.x); if (short > 0) { a.x -= short / 2; b.x += short / 2; } }
      }
    }
    for (const row of rows) for (let i = 1; i < row.length; i++) row[i].x = Math.max(row[i].x, row[i - 1].x + (row[i - 1].w + row[i].w) / 2 + BOX.gapX);
    const y = (c) => c.row * (BOX.h + BOX.gapY);
    for (const chain of lines) {
      const last = chain[chain.length - 1], first = chain[0];
      let d;
      if (last.row <= first.row) { const side = Math.max(first.x, last.x) + BOX.w / 2 + 24; d = `M${r1(first.x + BOX.w / 2)} ${y(first)}C${r1(side)} ${y(first)} ${r1(side)} ${y(last)} ${r1(last.x + BOX.w / 2 + 2)} ${y(last)}`; }
      else {
        d = `M${r1(first.x)} ${y(first) + BOX.h / 2}`;
        for (let i = 1; i < chain.length; i++) {
          const a = chain[i - 1], b = chain[i], y0 = y(a) + (i === 1 ? BOX.h / 2 : 0), y1 = y(b) - (i === chain.length - 1 ? BOX.h / 2 + 2 : 0), m = (y0 + y1) / 2;
          d += `C${r1(a.x)} ${m} ${r1(b.x)} ${m} ${r1(b.x)} ${y1}`;
        }
      }
      box.append(s('path', { class: 'route', d }));
    }
    let x0 = Infinity, x1 = -Infinity;
    for (const n of nodes) {
      const c = cells.get(n), e = byId.get(n), ch = trace.change.get(n), start = n === trace.id, kind = start ? 'policy' : n === ATTEMPTS || n === DEATHS ? 'outcome' : e.type;
      x0 = Math.min(x0, c.x - BOX.w / 2); x1 = Math.max(x1, c.x + BOX.w / 2);
      const g = s('g', { class: `step is-${kind} ${deltaClass(ch)}`, transform: `translate(${r1(c.x)} ${y(c)})`, 'data-step': n });
      const tip = s('title'); tip.textContent = `${stepName(e)}. Click to see it on the model`;
      g.append(tip, s('rect', { x: -BOX.w / 2, y: -BOX.h / 2, width: BOX.w, height: BOX.h, rx: e.type === 'stock' ? 2 : e.type === 'flow' ? 9 : 20 }));
      let words = fold(n === ATTEMPTS ? 'Suicide attempts' : n === DEATHS ? 'Suicide deaths' : stepName(e), 21);
      if (words.length > 2) words = [words[0], words[1].slice(0, 22) + '…'];
      words.forEach((w, i) => { const t = s('text', { x: 13 - BOX.w / 2, y: r1(4.5 - (words.length - 1) * 7.5 + i * 15) }); t.textContent = w; g.append(t); });
      const t = s('text', { class: 'delta', x: BOX.w / 2 - 12, y: 4.5 }); t.textContent = start ? 'On' : deltaText(ch).replace('from zero', 'new'); g.append(t);
      box.append(g);
    }
    box.box = { x: x0 - 40, y: -BOX.h / 2 - 24, w: x1 - x0 + 80, h: (rows.length - 1) * (BOX.h + BOX.gapY) + BOX.h + 48 };
  }

  function pathPanel(box) {
    const list = M.elements.filter(isSwitch), at = list.findIndex((e) => e.id === policy), move = (d) => openPath(list[(at + d + list.length) % list.length].id);
    const pick = h('select', { 'aria-label': 'Policy', onchange: (ev) => openPath(ev.target.value) }, list.map((e) => h('option', { value: e.id, selected: e.id === policy }, policyName(e.id))));
    const out = [h('h2', {}, 'Policy path'), pick,
      h('div', { class: 'pair', style: 'margin:8px 0 12px' }, h('button', { type: 'button', onclick: () => move(-1) }, 'Previous'), h('button', { type: 'button', onclick: () => move(1) }, 'Next')),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Path shown as', style: 'margin-bottom:14px' },
        h('button', { type: 'button', 'aria-pressed': String(!onModel), onclick: () => { onModel = false; showTrace(); } }, 'Diagram'),
        h('button', { type: 'button', 'aria-pressed': String(onModel), onclick: () => { onModel = true; fromDiagram = false; showTrace(); } }, 'On the model'))];
    if (!trace) out.push(h('p', {}, check.errors.length ? 'Fix the equation marked in red to see the path.' : 'Running the model with this policy off and on…'));
    else {
      const [a, b] = trace.totals, row = (id) => h('button', { type: 'button', class: 'effect', onclick: () => go(id) }, h('span', {}, stepName(byId.get(id))), h('b', { class: deltaClass(trace.change.get(id)) }, deltaText(trace.change.get(id))));
      if (a && b) out.push(h('div', { class: 'totals' }, ['attempts', 'deaths'].map((k) => { const d = Math.round(b[k]) - Math.round(a[k]); return h('div', {}, h('span', {}, `Suicide ${k}, ${spanText()}`), h('b', {}, d ? `${d > 0 ? '+' : '−'}${Math.abs(d).toLocaleString('en-AU')}` : 'No change')); })));
      if (trace.entries.length) out.push(h('h3', {}, 'Where it acts first'), trace.entries.map(row));
      else out.push(h('p', {}, 'With these settings the policy does not change any flow of people, so attempts and deaths stay the same.'));
      const people = peopleStocks(), top = M.elements.filter((e) => people.has(e.id) && e.id !== ATTEMPTS && e.conveyor === undefined && e.id !== 'Suicide_deaths' && Math.abs(trace.change.get(e.id).rel) >= 5e-4).sort((x, y) => Math.abs(trace.change.get(y.id).to - trace.change.get(y.id).from) - Math.abs(trace.change.get(x.id).to - trace.change.get(x.id).from)).slice(0, 5);
      if (top.length) out.push(h('h3', {}, 'Groups whose size changes most'), top.map((e) => row(e.id)));
      out.push(h('p', { style: 'margin-top:14px' }, `${onModel ? 'Bright elements are on the path. Faint colour marks other elements that change by 1% or more. ' : ''}Percentages compare the average over ${a ? spanText() : 'the run'} with the policy on and off, keeping your other settings. The path shows the shortest routes to attempts and deaths; smaller side effects also travel through the rest of the model.`));
    }
    out.push(h('h3', {}, 'All policies'));
    if (ranking && ranking.key === rankKey()) {
      out.push(h('table', { class: 'rank' }, h('thead', {}, h('tr', {}, h('th', {}, 'One at a time'), h('th', {}, 'Attempts'), h('th', {}, 'Deaths'))), h('tbody', {}, ranking.rows.map((r) => h('tr', {}, h('td', {}, h('button', { type: 'button', onclick: () => openPath(r.id) }, policyName(r.id))), ...['attempts', 'deaths'].map((k) => h('td', {}, `${r[k] > 0.05 ? '+' : r[k] < -0.05 ? '−' : ''}${Math.abs(r[k]).toFixed(1)}%`)))))));
    } else out.push(h('button', { type: 'button', disabled: !!(ranking && ranking.busy) || !!check.errors.length || !tenYear(now), onclick: rankAll }, ranking && ranking.busy ? ranking.busy : 'Compare all policies'));
    box.dataset.for = ''; const pane = box.parentElement, top = pane.scrollTop; box.replaceChildren(...out.flat()); pane.scrollTop = top;
  }
  const rankKey = () => JSON.stringify(M.elements.map((e) => [e.eqn, e.gf, e.conveyor, e.leak, e.inflows, e.outflows]));
  /* Each policy alone against no policy, on the model as it is now. */
  function rankAll() {
    const key = rankKey(), list = M.elements.filter(isSwitch), none = clone(M), rows = []; ranking = { busy: 'Comparing…' };
    none.elements.forEach((e) => { if (isSwitch(e)) e.eqn = '0'; });
    const show = () => { if (detail === 'paths' && !sel.size) inspector(); };
    show();
    // All at once: the worker takes them in turn, the server several at a time.
    stop('rank'); const got = new Map(), mine = ranking;
    [null, ...list].forEach((policyOn) => {
      const m = clone(none); if (policyOn) m.elements.find((e) => e.id === policyOn.id).eqn = '1';
      simulate(m, (msg) => {
        if (ranking !== mine) return;
        const t = msg.result && tenYear(wrap(msg.result));
        if (!t || rankKey() !== key) { stop('rank'); ranking = null; show(); return; }
        got.set(policyOn && policyOn.id, t); mine.busy = `Comparing… ${got.size} of ${list.length + 1}`; show();
        if (got.size <= list.length) return;
        const zero = got.get(null);
        for (const e of list) rows.push({ id: e.id, attempts: (got.get(e.id).attempts / zero.attempts - 1) * 100, deaths: (got.get(e.id).deaths / zero.deaths - 1) * 100 });
        ranking = { key, rows: rows.sort((x, y) => x.deaths - y.deaths) }; show();
      }, 'rank');
    });
  }

  /* ---------- toolbar ---------- */

  function download(name, text, type) {
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function load(model, past) { if (past) remember(); sel.clear(); prepare(model); charts = DEFAULT_CHARTS.map((c) => (c === '@selected' || byId.has(c) ? c : '@selected')); if (!byId.has(DEFAULT_CHARTS[0])) charts = ['@selected']; week = Infinity; now = null; refresh(); showResults(); home(); }
  /* Opening view: the care pathway at a readable size; everything for other models. */
  function home() {
    const core = M.elements.filter((e) => e.type === 'stock' && e.x < 1700 && e.y < 1750);
    if (M.elements.length < 60 || !core.length) return frameOn(bounds());
    const xs = core.map((e) => e.x), ys = core.map((e) => e.y); // most of the pathway sits here
    const x = Math.min(...xs) - 190, y = Math.min(...ys) - 110;
    frameOn({ x, y, w: Math.max(...xs) - x + 120, h: Math.max(...ys) - y + 60 });
    if (view.k < 0.66) { view.k = 0.66; view.x = 86 - x * view.k; view.y = 10 - y * view.k; look(); }
  }
  const closeMenu = (but) => document.querySelectorAll('.menu').forEach((m) => { if (m !== but) m.removeAttribute('open'); });
  $('undo').onclick = () => travel(undo, redo); $('redo').onclick = () => travel(redo, undo);
  $('run').onclick = run; $('play').onclick = play;
  $('auto').onchange = (ev) => { if (ev.target.checked) run(); };
  $('time').oninput = (ev) => { if (playing) play(); week = +ev.target.value; showTime(); };
  $('zoomIn').onclick = () => zoom(1.25); $('zoomOut').onclick = () => zoom(0.8); $('fit').onclick = () => frameOn(bounds());
  document.querySelectorAll('button[data-detail]').forEach((b) => { b.onclick = () => { const was = detail; setDetail(b.dataset.detail); if (detail !== 'paths' && was !== 'paths') home(); }; });
  $('find').onchange = (ev) => {
    const q = ev.target.value.trim().toLowerCase(); if (!q) return;
    const e = M.elements.find((o) => title(o).toLowerCase() === q || o.name.toLowerCase() === q) || M.elements.find((o) => title(o).toLowerCase().includes(q) || o.name.toLowerCase().includes(q));
    if (e) { go(e.id); ev.target.value = ''; } else toast(`No element matches "${ev.target.value}"`);
  };
  $('pin').onclick = () => { base = now; $('baseName').textContent = 'Saved run'; $('unpin').hidden = false; showResults(); };
  $('unpin').onclick = () => { compareWithOriginal(); };
  $('saveFile').onclick = () => { closeMenu(); download('sandbox-model.json', JSON.stringify(M, null, 1), 'application/json'); };
  $('saveCsv').onclick = () => {
    closeMenu(); if (!now) return;
    const cell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v), cols = now.ids.map((id, i) => i).filter((i) => byId.has(now.ids[i]));
    const rows = [[M.sim.unit, ...(inYears() ? ['year'] : []), ...cols.map((i) => cell(byId.get(now.ids[i]).name))].join(',')];
    now.times.forEach((t, r) => rows.push([t, ...(inYears() ? [toX(t).toFixed(4)] : []), ...cols.map((i) => now.series[i][r])].join(',')));
    download('sandbox-results.csv', rows.join('\n'), 'text/csv');
  };
  $('openFile').onclick = () => { closeMenu(); $('fileInput').click(); };
  $('fileInput').onchange = async (ev) => {
    const file = ev.target.files[0]; ev.target.value = ''; if (!file) return;
    try { if (file.size > 2e7) throw new Error('The file is too large'); load(readModel(JSON.parse(await file.text())), true); } catch (err) { toast(err instanceof SyntaxError ? 'This is not a sandbox model file' : err.message); }
  };
  $('blank').onclick = () => { closeMenu(); load({ name: 'New model', sim: { start: 0, stop: 520, stepsPerUnit: 26, unit: 'week' }, elements: [], ghosts: [], links: [], frames: [] }, true); toast('Blank model. Undo brings the last one back'); };
  $('reset').onclick = () => { closeMenu(); load(published(version), true); toast('Model restored. Undo brings your version back'); };
  document.addEventListener('click', (ev) => { closeMenu(ev.target.closest('.menu')); });
  let sizeTimer; window.addEventListener('resize', () => { clearTimeout(sizeTimer); sizeTimer = setTimeout(() => { miniView(); drawCharts(); }, 150); });

  /* ---------- versions of the model ---------- */

  function compareWithOriginal() {
    const v = VERSIONS[version];
    base = v.original; $('baseName').textContent = `${v.word[0].toUpperCase()}${v.word.slice(1)} model`; $('unpin').hidden = true;
    $('unpin').textContent = `Compare with the ${v.word}`;
    if (now) showResults();
  }
  /* Copies saved before the 2018 version added secondary places by the year. */
  function yearlyPlaces(model) {
    const fixed = window.ANDREW_MODEL.elements.find((e) => e.id === 'Flow_31').eqn, f = model.elements.find((e) => e.id === 'Flow_31');
    if (f && fixed === `(${f.eqn})/52`) f.eqn = fixed;
    return model;
  }
  function savedCopy(v) {
    try {
      const text = localStorage.getItem(VERSIONS[v].store), old = v === 2018 && !text && OLD_STORES.find((k) => localStorage.getItem(k));
      if (text || !old) return text ? readModel(JSON.parse(text)) : null;
      const model = yearlyPlaces(readModel(JSON.parse(localStorage.getItem(old))));
      return old === OLD_STORES[0] ? model : dropScratch(model);
    } catch (err) { return null; }
  }
  function openVersion(v) {
    version = v; undo = VERSIONS[v].undo; redo = VERSIONS[v].redo;
    stop('run', 'trace', 'rank'); clearInterval(clock); ranking = null; $('versionName').textContent = VERSIONS[v].years;
    document.querySelectorAll('[data-version]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.version === v));
    const mine = savedCopy(v);
    now = null; latest = 0; compareWithOriginal(); historyButtons();
    if (!VERSIONS[v].original) simulate(published(v), (msg) => {
      if (!msg.result) return;
      VERSIONS[v].original = wrap(msg.result);
      if (version === v && !base) compareWithOriginal();
    }, 'published');
    load(mine || published(v), false);
    return mine;
  }
  $('versions').querySelector('summary').onclick = () => { if (detail !== 'full') { const was = detail; setDetail('full'); if (was !== 'paths') home(); } };
  document.querySelectorAll('[data-version]').forEach((b) => { b.onclick = () => {
    closeMenu(); const v = +b.dataset.version; if (v === version) return;
    saveNow(); keep(CHOICE, String(v)); openVersion(v);
  }; });

  /* ---------- where the model runs ---------- */

  if (SERVER !== null) {
    try { python = localStorage.getItem(ENGINE) !== 'browser'; } catch (err) { /* private window */ }
    $('engine').value = python ? 'python' : 'browser'; $('engineBox').hidden = false;
    $('engine').onchange = (ev) => { python = ev.target.value === 'python'; keep(ENGINE, ev.target.value); stop('run', 'trace', 'rank'); traceJob++; tracing = null; ranking = null; run(); };
  }

  /* ---------- start ---------- */

  let chosen = 2026;
  try { if (localStorage.getItem(CHOICE) === '2018') chosen = 2018; } catch (err) { /* private window */ }
  setTool('select');
  if (openVersion(chosen)) toast('Your last version is back. Use Model file to restore the model');
  const asked = /^#path=(\w+)$/.exec(location.hash);
  if (asked && byId.has(asked[1]) && isSwitch(byId.get(asked[1])) && canTrace()) openPath(asked[1]);
})();
