/* Prices and purchase rules for the funded policies. Plain functions, no page code,
   so tests/policy-costs.test.js can check every published figure. */
(function (root) {
  'use strict';

  // State of the 2026 calibration on 1 July 2026 (see model-2026.js).
  const START = { distressed: 211717.23113920388, blackHole: 23621.976432813746, inpatients: 310.4309908341944, stayWeeks: 4.089059036872859, attemptSurvivorsPerWeek: 14.3873058789953, staff: 126.86656956494205, beds: 313 };
  const ANNUAL_BUDGET = 30000000;
  const CPI = { now: 103.64, y2024: 96.3125, fy2021: 81.6025, fy2019to20: 79.78625, fy2015: 74.1875 };

  /* STELLA graph functions, read with straight lines between points. */
  const curve = (ys, x0, x1) => (x) => {
    const p = Math.min(Math.max((x - x0) / (x1 - x0), 0), 1) * (ys.length - 1), i = Math.min(Math.floor(p), ys.length - 2);
    return ys[i] + (p - i) * (ys[i + 1] - ys[i]);
  };
  const lengthOfStay = curve([0, 0, 0.064, 0.192, 0.376, 0.53, 0.654, 0.797, 0.925, 0.974, 1], 0, 100);
  const recovery = curve([0.75, 0.759, 0.805, 0.887, 1, 1.09, 1.18, 1.248, 1.316, 1.368, 1.4], 0, 100);
  const GP_CURVE = [0, 2.2, 7.5, 13.9, 22.1, 43.8, 68.2, 88, 95.5, 100, 100];
  const gpRollout = (week) => curve(GP_CURVE, 0, 156)(week) / 100;
  // First week at which the rollout curve reaches a share.
  function gpWeek(share) {
    const y = share * 100;
    if (y <= 0) return 0;
    for (let i = 1; i < GP_CURVE.length; i++) if (y <= GP_CURVE[i]) return 15.6 * (i - 1 + (y - GP_CURVE[i - 1]) / (GP_CURVE[i] - GP_CURVE[i - 1]));
    return 156;
  }

  /* How each price is built from its sources. */
  const bedPrice = () => (58900000 + 86182000) / 313;
  const staffPrice = () => 30400000 / 4 / 35;
  const onlinePrice = () => 226.22 * CPI.now / CPI.fy2021;
  const headspacePrice = () => 234.45 * CPI.now / CPI.fy2021 * 22667 / 4111;
  const aftercareHour = () => (82388 * (0.1 / 1287 + 0.7 / 1149) + 104964 * 0.2 / 1149) * 1.12 * 1.2;
  const aftercarePrice = () => 12 * aftercareHour();
  const h2hPrice = () => 1882.41 * CPI.now / CPI.fy2019to20;
  const helplineHour = () => 104964 * 1.12 * 1.2 / 1149.2644;
  const helplineCall = () => helplineHour() * 65 / 60;
  const helplinePrice = () => 39 + 4 * helplineCall();
  const gpPrice = () => 360 * CPI.now / CPI.y2024;
  const gpRefresherEstimate = () => 387.39 * 3 / 6.5;
  const subacutePrice = () => (87503 + 1240916) / 100 * CPI.now / CPI.fy2015;
  const blackHoleCheck = () => { const tried = 104.19 * (3 * 10 + 15) / 60; return tried / (48 / 302) + 3 * 104.19; };

  /* Prices charged, as set in the study. low and high are the uncertainty range where one is set. */
  const PRICE = {
    beds: { base: 463521 }, staff: { base: 217143 },
    online: { low: 201.12, base: 287.31, high: 430.97 },
    reengage: { low: 800, base: 1000, high: 1500 },
    headspace: { low: 1231.35, base: 1641.80, high: 2216.43 },
    aftercare: { low: 905.57, base: 1207.42, high: 1630.02 },
    h2h: { base: 2445.20 }, helpline: { base: 570.91 }, gp: { base: 387.39 }, gpRefresher: { base: 180 },
    subacute: { base: subacutePrice() }, // charged unrounded
  };
  // Work in cents so that whole numbers of units are not lost to rounding.
  const units = (budget, price) => Math.max(0, Math.floor(Math.round(budget * 100) / Math.round(price * 100)));

  /* What a year's money buys, and what that sends to the model. */
  const beds = ({ units: n }, price) => ({ cost: n * price, beds: START.beds + n });
  const staff = ({ units: n }, price) => ({ cost: n * price, sessions: n * 20 * 0.5 * 1.105170509360694, staff: START.staff + n });
  const onlineAllowed = (perWeek) => perWeek === 0 || (perWeek >= 100 && perWeek <= 300);
  function online({ perWeek, referrals }, price) {
    const open = perWeek > 0, booked = 52 * perWeek * price, referred = open ? referrals * price : 0;
    return { allowed: onlineAllowed(perWeek), booked, referred, cost: booked + referred, places: 52 * perWeek };
  }
  function reengage({ rate }, price) {
    const people = START.blackHole * rate / 100;
    return { people, perWeek: people / 52, cost: people * price };
  }
  function headspace({ share }, price) {
    const target = START.distressed * 0.25, people = target * share / 100;
    return { target, people, cost: people * price, multiplier: 1 - 0.25 * share / 100 * 0.5 };
  }
  function aftercare({ budget }, price) {
    const eligible = START.attemptSurvivorsPerWeek * 52, n = units(budget, price), funded = Math.min(n / eligible, 1), share = Math.min(funded, 0.8);
    return { n, cost: n * price, eligible, funded, share, multiplier: 1 / (1 + 0.2 * share) };
  }
  // The highest coverage q for which q × discharges(q) fits the weekly places bought.
  function hospitalToHome({ budget }, price, state) {
    const { inpatients, stayWeeks } = state || START, n = units(budget, price), perWeek = n / 52;
    const discharges = (q) => inpatients / (stayWeeks * (1 - 0.25 * lengthOfStay(100 * q)));
    let q = 0;
    if (n > 0 && discharges(1) <= perWeek) q = 1;
    else if (n > 0) { let lo = 0, hi = 1; for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (mid * discharges(mid) <= perWeek) lo = mid; else hi = mid; } q = lo; }
    return { n, perWeek, cost: n * price, q, discharges: discharges(q), used: q * discharges(q), stayCut: n > 0 ? 0.25 * lengthOfStay(100 * q) : 0, recovery: n > 0 ? recovery(100 * q) : 1 };
  }
  function helpline({ budget }, price, distressed) {
    const n = units(budget, price), share = Math.min(n / (distressed || START.distressed), 0.4);
    return { n, cost: n * price, share, multiplier: 1 - 0.11 * share };
  }
  // Person-years can be bought in part, up to 400. The strength q scales both of the original effects.
  const SUBACUTE_CAP = 400;
  function subacute({ budget }, price) {
    const n = Math.min(Math.max(budget, 0) / price, SUBACUTE_CAP), q = n / SUBACUTE_CAP;
    return { n, cost: n * price, q, stepDown: 0.05 * (1 + q), stepDownInput: 1 + q, stressInput: 5 * q, distressMultiplier: 1 - 0.05 * q };
  }
  const gpPlaces = (trained) => Math.max(0, Math.floor(980 * gpRollout(Math.min(156, gpWeek(trained / 980) + 52)) - trained + 1e-9));
  function gpSplit(budget, places, eligible) {
    const first = PRICE.gp.base, again = PRICE.gpRefresher.base;
    const n = Math.min(places, units(budget, first)), r = Math.min(eligible, units(budget - first * n, again)), cost = Math.round((first * n + again * r) * 100) / 100;
    return { n, r, cost, left: Math.round((budget - cost) * 100) / 100 };
  }
  const gp = ({ budget, trained, eligible }) => ({ places: gpPlaces(trained), ...gpSplit(budget, gpPlaces(trained), Math.min(eligible, trained)) });
  const gpRecognition = (gain) => 0.10 * (1 + 0.5 * gain / 1400);

  const api = { START, ANNUAL_BUDGET, CPI, PRICE, units, beds, staff, online, reengage, headspace, aftercare, hospitalToHome, helpline, subacute, SUBACUTE_CAP, gp, gpSplit, gpPlaces, gpRecognition,
    build: { bedPrice, staffPrice, onlinePrice, headspacePrice, aftercareHour, aftercarePrice, h2hPrice, helplineHour, helplineCall, helplinePrice, gpPrice, gpRefresherEstimate, subacutePrice, blackHoleCheck } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PolicyCosts = api;
})(typeof self !== 'undefined' ? self : globalThis);
