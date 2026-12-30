/* The prices and worked examples shown on policies.html. */
const test = require('node:test');
const assert = require('node:assert');
const C = require('../assets/js/policy-costs.js');
const near = (got, want, tol) => assert.ok(Math.abs(got - want) <= tol, `${got} is not ${want}`);

test('each price follows from its sources', () => {
  const b = C.build, P = C.PRICE;
  near(b.bedPrice(), P.beds.base, 0.5); near(b.staffPrice(), P.staff.base, 0.5);
  near(b.onlinePrice(), P.online.base, 0.005); near(b.headspacePrice(), P.headspace.base, 0.005);
  near(b.aftercareHour(), 100.62, 0.005); near(b.aftercarePrice(), P.aftercare.base, 0.005);
  near(b.h2hPrice(), P.h2h.base, 0.005); near(b.helplineCall(), 132.978611, 1e-5); near(b.helplinePrice(), P.helpline.base, 0.005);
  near(b.gpPrice(), P.gp.base, 0.005); near(b.gpRefresherEstimate(), 178.80, 0.005);
  near(b.blackHoleCheck(), 804.2, 0.05);
});
test('ranges are the stated percentages of the base price', () => {
  for (const [id, lo, hi] of [['online', 0.7, 1.5], ['headspace', 0.75, 1.35], ['aftercare', 0.75, 1.35]]) { near(C.PRICE[id].low, C.PRICE[id].base * lo, 0.006); near(C.PRICE[id].high, C.PRICE[id].base * hi, 0.006); }
});
test('helpline: 100 packages and A$1 million', () => {
  const a = C.helpline({ budget: 57091 }, 570.91);
  assert.equal(a.n, 100); near(a.share, 0.0004723, 1e-7); near(1 - a.multiplier, 0.000052, 1e-6);
  const m = C.helpline({ budget: 1000000 }, 570.91);
  assert.equal(m.n, 1751); near(m.cost, 999663.41, 0.005); near(m.share, 0.0082705, 1e-7);
  near(C.helpline({ budget: 1e9 }, 570.91).multiplier, 0.956, 1e-12);
});
test('hospital to home: 3,545 packages cover 71.481% of discharges in the first step', () => {
  const h = C.hospitalToHome({ budget: 8668234 }, 2445.20);
  assert.equal(h.n, 3545); near(h.perWeek, 68.173, 0.0005); near(h.q, 0.71481, 0.000005); near(h.discharges, 95.372, 0.0005); near(h.used, h.perWeek, 1e-9);
  assert.equal(C.hospitalToHome({ budget: 0 }, 2445.20).recovery, 1);
  assert.equal(C.hospitalToHome({ budget: 3e7 }, 2445.20).q, 1);
});
test('GP training: the three A$30,000 examples', () => {
  assert.deepStrictEqual(C.gpSplit(30000, 100, 0), { n: 77, r: 0, cost: 29829.03, left: 170.97 });
  assert.deepStrictEqual(C.gpSplit(30000, 50, 100), { n: 50, r: 59, cost: 29989.5, left: 10.5 });
  assert.deepStrictEqual(C.gpSplit(30000, 0, 200), { n: 0, r: 166, cost: 29880, left: 120 });
  assert.equal(C.gpPlaces(0), 163); assert.equal(C.gpPlaces(980), 0); near(C.gpRecognition(980), 0.135, 1e-12);
});
test('online care: 100 places a week in 2026–27', () => {
  const o = C.online({ perWeek: 100, referrals: 1704.328495144739 }, 287.31);
  near(o.booked, 1494012, 0.01); near(o.cost, 1983682.62, 0.01);
  assert.equal(C.online({ perWeek: 50, referrals: 0 }, 287.31).allowed, false);
  assert.equal(C.online({ perWeek: 0, referrals: 1704 }, 287.31).cost, 0);
});
test('starting stocks are those of the 2026 calibration', () => {
  require('../assets/js/model-2026.js');
  const e = globalThis.CALIBRATION_2026.eqn, S = C.START;
  for (const [k, id] of [['distressed', 'Distressed_or_active_disorder'], ['blackHole', 'Black_Hole_System_gaps_lost_to_services'], ['inpatients', 'Receiving_secondary_MHS'], ['stayWeeks', 'Ave_length_of_stay_MHS_wks'], ['staff', 'nonsecondary_MHS_staff'], ['beds', 'secondary_MHS_beds']]) near(S[k], +e[id], 1e-9);
});
test('aftercare and headspace at the original strength', () => {
  near(C.aftercare({ budget: 1e6 }, 1207.42).multiplier, 1 / 1.16, 1e-12); near(C.aftercare({ budget: 1e6 }, 1207.42).eligible, 748.14, 0.005);
  const h = C.headspace({ share: 10 }, 1641.80); near(h.people, 5292.93, 0.005); near(h.multiplier, 0.9875, 1e-12);
});
test('sub-acute community management: price, limit and the five published steps', () => {
  const p = C.PRICE.subacute.base; near(p, 18558.02, 0.005);
  for (const [n, cost, rate, fall] of [[0, 0, 0.05, 0], [100, 1.8558e6, 0.0625, 0.0125], [200, 3.7116e6, 0.075, 0.025], [300, 5.5674e6, 0.0875, 0.0375], [400, 7.4232e6, 0.10, 0.05]]) {
    const r = C.subacute({ budget: n * p }, p);
    near(r.n, n, 1e-9); near(r.cost, cost, 50); near(r.stepDown, rate, 1e-12); near(1 - r.distressMultiplier, fall, 1e-12);
    near(r.stepDownInput, 1 + n / 400, 1e-12); near(r.stressInput, 5 * n / 400, 1e-12);
  }
  const all = C.subacute({ budget: 3e7 }, p); assert.equal(all.n, 400); near(all.cost / 3e7, 0.2474, 0.00005);
});
