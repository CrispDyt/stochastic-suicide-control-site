/* node --test tests/ : the page's engine against the Python model, plus small checks. */
const test = require('node:test');
const assert = require('node:assert');
const E = require('../assets/js/sd-engine.js');
require('../assets/js/model-data.js');
const reference = require('./python-reference.json');
const removed = new Set(globalThis.ANDREW_MODEL.removed.elements);

for (const [name, sc] of Object.entries(reference.scenarios)) {
  test(`matches Python: ${name}`, () => {
    const model = structuredClone(globalThis.ANDREW_MODEL);
    const el = (id) => model.elements.find((e) => e.id === id);
    for (const [id, v] of Object.entries(sc.set)) el(id).eqn = String(v);
    if (sc.unitFix) el('Flow_31').eqn = `(${el('Flow_31').eqn})/52`;
    const r = E.run(model, { saveEvery: 52 });
    for (const [week, row] of Object.entries(sc.rows)) {
      const k = r.times.indexOf(+week);
      reference.columns.forEach((c, i) => {
        if (removed.has(c)) return;
        const got = r.series[r.ids.indexOf(c)][k];
        assert.ok(Math.abs(got - row[i]) <= 1e-10 * Math.max(1, Math.abs(row[i])), `${c} at week ${week}: ${got} is not ${row[i]}`);
      });
    }
    assert.ok(r.maxError < 1e-7, 'conveyors and stocks agree');
  });
}

const sim = { start: 0, stop: 4, stepsPerUnit: 4, unit: 'week' };
const stock = (id, eqn, inflows, outflows, more) => ({ id, name: id, type: 'stock', eqn, inflows, outflows, ...more });
const flow = (id, eqn, more) => ({ id, name: id, type: 'flow', eqn, ...more });
const aux = (id, eqn, more) => ({ id, name: id, type: 'aux', eqn, ...more });

test('a stock funds its outflows in order and never goes below zero', () => {
  const r = E.run({ sim, elements: [stock('A', '1', [], ['x', 'y']), flow('x', '3'), flow('y', '4'), stock('B', '0', ['x'], []), stock('C', '0', ['y'], [])] });
  assert.deepStrictEqual(r.series.filter((_, i) => 'ABC'.includes(r.ids[i])).map((v) => v[4]), [0, 0.75, 0.25]);
});
test('a conveyor leaks along the transit and releases the rest at the end', () => {
  const m = { sim: { ...sim, stop: 3 }, elements: [stock('Q', '0', ['in'], ['out', 'leak'], { conveyor: '1' }), flow('in', 'IF TIME < 0.25 THEN 160 ELSE 0'), flow('out', '0'), flow('leak', '0.5', { leak: true }), stock('Done', '0', ['out'], []), stock('Left', '0', ['leak'], [])] };
  const r = E.run(m), last = (id) => r.series[r.ids.indexOf(id)][3];
  assert.ok(Math.abs(last('Done') - 20) < 1e-9 && Math.abs(last('Left') - 20) < 1e-9 && Math.abs(last('Q')) < 1e-9);
});
test('mistakes are reported, not run', () => {
  const errs = (els) => E.compile({ sim, elements: els }).errors.map((e) => e.message).join();
  assert.match(errs([aux('a', 'b+1')]), /Unknown variable "b"/);
  assert.match(errs([aux('a', '1+')]), /incomplete/);
  assert.match(errs([aux('a', 'alert(1)')]), /Unknown function/);
  assert.match(errs([aux('a', '1'), aux('A', '2')]), /used twice/);
  assert.throws(() => E.run({ sim, elements: [aux('a', 'b'), aux('b', 'a')] }), /Circular/);
  assert.throws(() => E.run({ sim, elements: [aux('a', '1/0')] }), /finite/);
});
test('operators follow STELLA precedence', () => {
  const val = (eqn) => E.run({ sim, elements: [aux('a', eqn)] }).series[0][0];
  assert.equal(val('2+3*4^2/8-1'), 7); assert.equal(val('-2^2'), -4);
  assert.equal(val('IF_THEN_ELSE(1 = 1 AND NOT 2 > 3, MAX(1,5), 0)'), 5);
});
