/* Stock-and-flow simulation engine for the sandbox.
 *
 * A port of suicide_model/engine.py and conveyor.py: Euler steps, one shared
 * set of flows per step, non-negative stocks that fund their outflows in
 * priority order, and conveyors with linear leakage along the full transit.
 * Runs in the page, in a Web Worker, and in Node (for the tests).
 */
(function (root) {
  'use strict';

  const canon = (name) => String(name).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');

  class ModelError extends Error {
    constructor(message, id) { super(message); this.elementId = id; }
  }

  /* ---------- equations ---------- */

  const FUNCTIONS = {
    MIN: [1, 99, (a) => `Math.min(${a.join(',')})`],
    MAX: [1, 99, (a) => `Math.max(${a.join(',')})`],
    ABS: [1, 1, (a) => `Math.abs(${a[0]})`],
    EXP: [1, 1, (a) => `Math.exp(${a[0]})`],
    LN: [1, 1, (a) => `Math.log(${a[0]})`],
    LOG10: [1, 1, (a) => `Math.log10(${a[0]})`],
    SQRT: [1, 1, (a) => `Math.sqrt(${a[0]})`],
    INT: [1, 1, (a) => `Math.floor(${a[0]})`],
    ROUND: [1, 1, (a) => `Math.round(${a[0]})`],
    SIN: [1, 1, (a) => `Math.sin(${a[0]})`],
    COS: [1, 1, (a) => `Math.cos(${a[0]})`],
    STEP: [2, 2, (a) => `(R.time>=${a[1]}?${a[0]}:0)`],
    RAMP: [2, 2, (a) => `(R.time>${a[1]}?(${a[0]})*(R.time-(${a[1]})):0)`],
    // A value that changes on set dates: SCHEDULE(first value, time, value, time, value, ...)
    SCHEDULE: [1, 199, (a) => { let out = a[0]; for (let i = 1; i + 1 < a.length; i += 2) out = `(R.time>=${a[i]}-1e-9?${a[i + 1]}:${out})`; return out; }],
    IF_THEN_ELSE: [3, 3, (a) => `((${a[0]})?(${a[1]}):(${a[2]}))`],
  };
  const CONSTANTS = { TIME: 'R.time', DT: 'R.dt', STARTTIME: 'R.start', STOPTIME: 'R.stop', PI: 'Math.PI' };

  function tokenize(text) {
    const out = [];
    const re = /\s+|(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_\u00c0-\uffff][\w\u00c0-\uffff]*)|"([^"]+)"|(<>|!=|<=|>=|[-+*/^(),=<>])/y;
    while (re.lastIndex < text.length) {
      const at = re.lastIndex;
      const m = re.exec(text);
      if (!m) throw new ModelError(`Unexpected character "${text[at]}"`);
      if (m[1] !== undefined) out.push({ t: 'num', v: m[1], at });
      else if (m[2] !== undefined) out.push({ t: 'id', v: m[2], at });
      else if (m[3] !== undefined) out.push({ t: 'id', v: m[3], quoted: true, at });
      else if (m[4] !== undefined) out.push({ t: m[4], at });
    }
    out.push({ t: 'end', at: text.length });
    return out;
  }

  /* Recursive descent. Every piece of emitted JavaScript comes from this
     parser, never from the user's text, so equations cannot run code. */
  function parseEquation(text, resolve, initSlot) {
    const toks = tokenize(String(text));
    let p = 0;
    const deps = new Set();
    const word = (w) => toks[p].t === 'id' && !toks[p].quoted && toks[p].v.toUpperCase() === w;
    const fail = (msg) => { throw new ModelError(msg); };
    const describe = (tk) => (tk.t === 'end' ? 'the end of the equation' : `"${tk.v || tk.t}"`);
    const expect = (t) => { if (toks[p].t !== t) fail(`Expected "${t}" but found ${describe(toks[p])}`); p++; };

    function or() { let a = and(); while (word('OR')) { p++; const b = and(); a = `(${a}||${b}?1:0)`; } return a; }
    function and() { let a = not(); while (word('AND')) { p++; const b = not(); a = `(${a}&&${b}?1:0)`; } return a; }
    function not() { if (word('NOT')) { p++; return `(${not()}?0:1)`; } return cmp(); }
    function cmp() {
      const a = sum(); const op = { '=': '===', '<>': '!==', '!=': '!==', '<': '<', '>': '>', '<=': '<=', '>=': '>=' }[toks[p].t];
      if (!op) return a;
      p++; return `(${a}${op}${sum()}?1:0)`;
    }
    function sum() { let a = product(); while (toks[p].t === '+' || toks[p].t === '-') { const o = toks[p++].t; a = `(${a}${o} ${product()})`; } return a; }
    function product() {
      let a = unary();
      for (;;) {
        if (toks[p].t === '*' || toks[p].t === '/') { const o = toks[p++].t; a = `(${a}${o}${unary()})`; }
        else if (word('MOD')) { p++; a = `(${a}%${unary()})`; }
        else return a;
      }
    }
    function unary() {
      if (toks[p].t === '-') { p++; return `(- ${unary()})`; }
      if (toks[p].t === '+') { p++; return unary(); }
      return power();
    }
    function power() { const a = atom(); if (toks[p].t !== '^') return a; p++; return `Math.pow(${a},${unary()})`; }
    function atom() {
      const tk = toks[p];
      if (tk.t === 'num') { p++; return String(Number(tk.v)); }
      if (tk.t === '(') { p++; const a = or(); expect(')'); return a; }
      if (tk.t !== 'id') fail(tk.t === 'end' ? 'The equation is incomplete' : `Unexpected ${describe(tk)}`);
      p++;
      const upper = tk.v.toUpperCase();
      if (!tk.quoted && upper === 'IF') {
        const c = or(); if (!word('THEN')) fail('IF needs THEN'); p++;
        const a = or(); if (!word('ELSE')) fail('IF needs ELSE'); p++;
        return `((${c})?(${a}):(${or()}))`;
      }
      if (!tk.quoted && toks[p].t === '(' && (FUNCTIONS[upper] || upper === 'INIT')) {
        p++;
        const args = [or()];
        while (toks[p].t === ',') { p++; args.push(or()); }
        expect(')');
        if (upper === 'INIT') { if (args.length !== 1) fail('INIT takes 1 input'); return initSlot(args[0]); }
        const [lo, hi, emit] = FUNCTIONS[upper];
        if (upper === 'SCHEDULE' && args.length % 2 === 0) fail('SCHEDULE takes a first value, then pairs of a time and a value');
        if (args.length < lo || args.length > hi) fail(`${upper} takes ${lo === hi ? lo : lo + ' or more'} input${hi === 1 ? '' : 's'}`);
        return emit(args);
      }
      const idx = resolve(tk.v);
      if (idx !== undefined) { deps.add(idx); return `g(${idx})`; }
      if (!tk.quoted && CONSTANTS[upper]) return CONSTANTS[upper];
      return fail(toks[p].t === '(' ? `Unknown function "${tk.v}"` : `Unknown variable "${tk.v}"`);
    }
    const code = or();
    if (toks[p].t !== 'end') fail(`Unexpected ${describe(toks[p])}`);
    return { code, deps: [...deps] };
  }

  /* ---------- pieces ---------- */

  function graph(gf, x) {
    const n = gf.y.length;
    if (x <= gf.x0) return gf.y[0];
    if (x >= gf.x1) return gf.y[n - 1];
    const f = (x - gf.x0) / (gf.x1 - gf.x0) * (n - 1);
    const i = Math.min(n - 2, Math.floor(f));
    return gf.y[i] + (gf.y[i + 1] - gf.y[i]) * (f - i);
  }

  /* Slat queue: index 0 (at `head`) is oldest. Each leak removes
     original * fraction / steps from every slat per step, in priority order. */
  class Conveyor {
    /* `fill` is [remaining, original] per slat, oldest first, for a conveyor
       that starts part-way through a longer history. */
    constructor(steps, amount, fractions, fill) {
      if (fill) {
        const held = fill[0].reduce((s, v) => s + v, 0), scale = Math.abs(held - amount) < 1e-6 ? 1 : held > 0 ? amount / held : 0;
        this.n = steps; this.head = 0; this.leaky = fractions.length > 0;
        this.remaining = Float64Array.from(fill[0], (v) => v * scale); this.original = Float64Array.from(fill[1], (v) => v * scale);
        return;
      }
      const total = Math.min(1, fractions.reduce((s, f) => s + clamp01(f), 0));
      let weights = 0;
      for (let i = 0; i < steps; i++) weights += 1 - total * (steps - 1 - i) / steps;
      const batch = amount / weights;
      this.n = steps; this.head = 0; this.leaky = fractions.length > 0;
      this.original = new Float64Array(steps).fill(batch);
      this.remaining = new Float64Array(steps);
      for (let i = 0; i < steps; i++) this.remaining[i] = batch * (1 - total * (steps - 1 - i) / steps);
    }
    prepare(fractions) {
      const leaked = fractions.map((raw) => {
        const f = clamp01(raw) / this.n;
        let sum = 0;
        for (let k = 0; k < this.n; k++) {
          const i = (this.head + k) % this.n;
          const take = Math.min(this.remaining[i], this.original[i] * f);
          this.remaining[i] -= take; sum += take;
        }
        return sum;
      });
      return [leaked, this.remaining[this.head]];
    }
    advance(incoming) {
      this.remaining[this.head] = this.original[this.head] = Math.max(0, incoming);
      this.head = (this.head + 1) % this.n;
    }
    amount() { let s = 0; for (const v of this.remaining) s += v; return s; }
  }
  /* The saved contents fit only while the transit time is unchanged. */
  const usable = (fill, steps, amount) => (fill && fill[0].length === steps && fill[1].length === steps && (amount === 0 || fill[0].some((v) => v > 0)) ? fill : undefined);
  const clamp01 = (v) => Math.min(1, Math.max(0, v));

  /* ---------- compile ---------- */

  /* Returns {errors:[{id,message}], deps:{id:[id]}} plus what run() needs. */
  function compile(model) {
    const els = model.elements;
    const byName = new Map(), byId = new Map(), errors = [], deps = {};
    els.forEach((e, i) => {
      const k = canon(e.name);
      if (!k) errors.push({ id: e.id, message: 'This element needs a name' });
      else if (byName.has(k)) errors.push({ id: e.id, message: `The name "${e.name}" is used twice` });
      else byName.set(k, i);
      byId.set(e.id, i);
    });
    const resolve = (name) => byName.get(canon(name));
    const inits = [];
    const initSlot = (code) => { inits.push(code); return `R.init[${inits.length - 1}]`; };
    const code = new Array(els.length).fill('0'), len = {};
    const terminal = new Set(); // main outflow of a conveyor: its equation is not used
    const owner = new Array(els.length).fill(-1);
    els.forEach((e, i) => {
      if (e.type !== 'stock') return;
      const outs = e.outflows.map((f) => byId.get(f));
      outs.forEach((f) => { owner[f] = i; });
      if (e.conveyor !== undefined) {
        const main = outs.filter((f) => !els[f].leak);
        main.forEach((f) => terminal.add(f));
        if (main.length !== 1) errors.push({ id: e.id, message: main.length ? 'A conveyor has one main outflow. Mark the others as leaks' : 'A conveyor needs one main outflow that is not a leak' });
      }
    });
    els.forEach((e, i) => {
      deps[e.id] = [];
      if (terminal.has(i)) return;
      try {
        const r = parseEquation(e.eqn, resolve, initSlot);
        code[i] = r.code; deps[e.id] = r.deps.map((d) => els[d].id);
      } catch (err) { errors.push({ id: e.id, message: err.message }); }
      if (e.type === 'stock' && e.conveyor !== undefined) {
        try { len[i] = parseEquation(e.conveyor, resolve, initSlot).code; }
        catch (err) { errors.push({ id: e.id, message: `Transit time: ${err.message}` }); }
      }
    });
    return { model, els, byId, owner, terminal, code, len, inits, deps, errors };
  }

  /* ---------- run ---------- */

  function run(model, options) {
    const opt = options || {};
    const c = compile(model);
    if (c.errors.length) throw Object.assign(new ModelError(c.errors[0].message, c.errors[0].id), { errors: c.errors });
    const { els, byId, owner, terminal } = c;
    const n = els.length, sim = model.sim;
    const per = sim.stepsPerUnit, dt = 1 / per;
    const steps = Math.round((sim.stop - sim.start) * per);
    const saveEvery = Math.max(1, Math.round((opt.saveEvery || 1) * per));
    const val = new Float64Array(n), state = new Uint8Array(n); // 0 unknown, 1 being worked out, 2 known
    const stock = new Float64Array(n), cumulative = new Float64Array(n);
    const R = { time: sim.start, dt, start: sim.start, stop: sim.stop, init: new Float64Array(c.inits.length) };
    const trail = [], locks = new Set();
    const g = (i) => (state[i] === 2 ? val[i] : solve(i));
    const make = (src) => new Function('g', 'R', `return function(){return ${src};}`)(g, R);
    const eq = c.code.map(make);
    const inits = c.inits.map(make);
    const isStock = els.map((e) => e.type === 'stock');
    const inflows = els.map((e) => (e.type === 'stock' ? e.inflows.map((f) => byId.get(f)) : null));
    const outflows = els.map((e) => (e.type === 'stock' ? e.outflows.map((f) => byId.get(f)) : null));
    const leaks = outflows.map((o) => o && o.filter((f) => els[f].leak));
    const flowIdx = [], stockIdx = [];
    els.forEach((e, i) => { if (e.type === 'flow') flowIdx.push(i); if (e.type === 'stock') stockIdx.push(i); });
    const queues = new Map();
    let booting = true, limited = 0;

    const equation = (i) => {
      let v = eq[i]();
      if (els[i].gf) v = graph(els[i].gf, v);
      if (typeof v === 'boolean') v = v ? 1 : 0;
      if (!Number.isFinite(v)) throw new ModelError(`${els[i].name} is not a finite number at ${sim.unit} ${+R.time.toFixed(2)}. Check for a division by zero`, els[i].id);
      return v;
    };
    // Flows are one-way (the STELLA uniflow), so a negative request is zero.
    const request = (i) => Math.max(0, equation(i));

    function solve(i) {
      const lock = els[i].type === 'flow' && owner[i] >= 0 && queues.has(owner[i]) ? owner[i] : i;
      if (state[i] === 1 || (lock !== i && locks.has(lock))) {
        const loop = trail.slice(Math.max(0, trail.indexOf(i))).concat(i).map((k) => els[k].name);
        throw new ModelError(`Circular equations: ${loop.join(' → ')}. A loop has to pass through a stock`, els[i].id);
      }
      state[i] = 1; trail.push(i);
      if (lock !== i) locks.add(lock);
      if (els[i].type !== 'flow' || booting) val[i] = els[i].type === 'flow' ? (terminal.has(i) ? 0 : request(i)) : equation(i);
      else if (lock !== i) conveyorFlows(lock);
      else if (owner[i] >= 0) val[i] = funded(i, owner[i]);
      else val[i] = request(i);
      if (lock !== i) locks.delete(lock);
      trail.pop(); state[i] = 2;
      return val[i];
    }

    function conveyorFlows(s) {
      const [out, end] = queues.get(s).prepare(leaks[s].map(request));
      leaks[s].forEach((f, k) => { val[f] = out[k] / dt; state[f] = 2; });
      const main = outflows[s].find((f) => !els[f].leak);
      val[main] = end / dt; state[main] = 2;
    }

    function funded(i, s) {
      const want = request(i), amount = stock[s];
      let prior = 0;
      for (const f of outflows[s]) { if (f === i) break; prior += g(f); }
      if (want + prior <= amount / dt) return want;
      let incoming = 0;
      for (const f of inflows[s]) incoming += g(f);
      const left = Math.max(0, Math.max(0, amount / dt + incoming) - prior);
      if (left < want - 1e-9) { limited++; return left; }
      return want;
    }

    // Starting values. Stocks may refer to constants and to other stocks.
    state.fill(0);
    for (const s of stockIdx) {
      stock[s] = Math.max(0, g(s));
      const over = opt.initial && opt.initial[els[s].id];
      if (over !== undefined) stock[s] = over;
    }
    const begin = () => { state.fill(0); for (const s of stockIdx) { val[s] = stock[s]; state[s] = 2; } };
    begin();
    // Filled in one go, so every conveyor starts from the same state.
    const starting = [];
    for (const s of stockIdx) {
      if (els[s].conveyor === undefined) continue;
      const length = make(c.len[s])(), k = Math.round(length * per);
      if (!(k >= 1) || k > 1e6 || Math.abs(k * dt - length) > 1e-9) throw new ModelError(`The transit time of ${els[s].name} has to be a positive multiple of 1/${per} ${sim.unit}`, els[s].id);
      starting.push([s, new Conveyor(k, stock[s], leaks[s].map(request), usable(els[s].fill, k, stock[s]))]);
    }
    for (const [s, q] of starting) queues.set(s, q);
    booting = false;
    begin();
    for (let k = 0; k < inits.length; k++) R.init[k] = inits[k]();

    const rows = Math.floor(steps / saveEvery) + 1;
    const times = new Float64Array(rows);
    const series = els.map(() => new Float64Array(rows));
    const totals = els.map((e) => (e.type === 'flow' ? new Float64Array(rows) : null));
    let maxError = 0;
    // Stocks brought into line with an outside figure on set dates: [[time, value], ...]
    const setAt = new Map();
    for (const s of stockIdx) for (const [t, v] of els[s].set || []) {
      const k = Math.round((t - sim.start) * per);
      if (queues.has(s)) throw new ModelError(`${els[s].name} is a conveyor, so it cannot be set on a date`, els[s].id);
      if (k > 0) setAt.set(k, [...(setAt.get(k) || []), [s, v]]);
    }
    const incomingRate = new Float64Array(n);
    for (let step = 0; step <= steps; step++) {
      R.time = sim.start + step * dt;
      for (const [s, v] of setAt.get(step) || []) stock[s] = v;
      begin();
      for (const f of flowIdx) g(f);
      if (step % saveEvery === 0) {
        const r = step / saveEvery;
        times[r] = R.time;
        for (let i = 0; i < n; i++) { series[i][r] = g(i); if (totals[i]) totals[i][r] = cumulative[i]; }
      }
      if (step === steps) break;
      for (const s of stockIdx) {
        let inn = 0, out = 0;
        for (const f of inflows[s]) inn += val[f];
        for (const f of outflows[s]) out += val[f];
        incomingRate[s] = inn;
        let next = stock[s] + dt * (inn - out);
        if (next < 0) { if (next < -1e-7) throw new ModelError(`${els[s].name} went below zero`, els[s].id); if (!queues.has(s)) next = 0; }
        stock[s] = next;
      }
      for (const f of flowIdx) cumulative[f] += val[f] * dt;
      for (const [s, q] of queues) {
        q.advance(incomingRate[s] * dt);
        if (step % saveEvery === 0) maxError = Math.max(maxError, Math.abs(q.amount() - stock[s]));
      }
    }
    return { ids: els.map((e) => e.id), times, series, totals, limited, maxError };
  }

  /* Value at any time by linear interpolation of saved points. */
  function at(times, values, t) {
    if (t <= times[0]) return values[0];
    const last = times.length - 1;
    if (t >= times[last]) return values[last];
    let lo = 0, hi = last;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (times[m] <= t) lo = m; else hi = m; }
    return values[lo] + (values[hi] - values[lo]) * (t - times[lo]) / (times[hi] - times[lo]);
  }

  const api = { canon, tokenize, compile, run, at, graph, Conveyor, ModelError, functions: Object.keys(FUNCTIONS).concat('INIT') };
  root.SDEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // Inside a Web Worker: run models that the page sends.
  if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    root.onmessage = (ev) => {
      const { job, model, options } = ev.data;
      try { root.postMessage({ job, result: run(model, options) }); }
      catch (err) { root.postMessage({ job, error: { message: err.message, id: err.elementId, errors: err.errors } }); }
    };
  }
})(typeof self !== 'undefined' ? self : globalThis);
