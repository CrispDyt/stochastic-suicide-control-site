#!/usr/bin/env python3
"""Turn the 2026 calibration into assets/js/model-2026.js for the sandbox.

    python tools/build_calibrated_model.py "/path/to/Suicide Model"

Needs the Python environment of that project (PySD). It replays July 2016 to
June 2026 with research/ws2026_retained_c1, takes the state on 1 July 2026
(stocks and everything inside the conveyors) and writes only what differs from
the 2018 model in model-data.js. It also writes tests/python-reference-2026.json:
the no-policy forecast and every policy alone, started in July 2026 at the
strength of the 2018 model, for tests/engine.test.js to compare with.
"""
import csv
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

SITE = Path(__file__).resolve().parents[1]
START, STOP, YEAR_WEEKS = 520, 1040, 52
SWITCH_ENDS = ("_off_on", "_on_off")


def site_model():
    text = (SITE / "assets/js/model-data.js").read_text(encoding="utf-8")
    return json.loads(text[text.index("ANDREW_MODEL = ") + 15:].rstrip().rstrip(";"))


def replay(folder, on=()):
    """The calibrated run from July 2026, with the named policies switched on.
    Returns the opening state, year-end values and ten-year totals."""
    os.chdir(folder)
    sys.path.insert(0, str(folder))
    from research.ws2026_popindexed.model import NEW, b, core, start
    from research.ws2026_retained_c1.run import parameters

    site = site_model()
    ids = [e["id"] for e in site["elements"]]
    stocks = [e["id"] for e in site["elements"] if e["type"] == "stock"]
    original = {e["id"]: e["eqn"] for e in site["elements"]}
    p = parameters()
    with core.continuous(p) as sim:
        first = sim.read(["CS_per_100K", "Infrastructure_per_100K"])
        for y in range(2017, 2027):
            start(sim, NEW, p, y)
            sim.advance(YEAR_WEEKS, ["Suicide_deaths"], saveper=YEAR_WEEKS)
            b.external(sim, b.ERP, b.YEAR[y]["erp"])
        start(sim, NEW, p, 2027)
        weeks = [i for i in ids if i.lower().startswith("week_to_")]
        change = {w: float(START) for w in weeks}
        # Policy strengths go back to the 2018 values. The calibration had set
        # these three to zero, or to its maintenance programme before July 2026.
        for name in ("Infrastructure_Spend_pa", "Target_level_of_community_support", "Annual_training_units",
                     "staff_increase_pa"):
            change[name] = float(original[name])
        # New places are per year, so the weekly flow is a 52nd of them.
        change["Extra_Sec_places_pa"] = float(original["Extra_Sec_places_pa"]) / YEAR_WEEKS
        change.update({name: 1.0 for name in on})
        sim.update_parameters(change)

        snap = sim.snapshot()
        opening = {
            "initial": first,
            "stocks": {k: float(v) for k, v in sim.read(stocks).items()},
            "fill": {k: [[float(v) for v in q["remaining"]], [float(v) for v in q["original"]]]
                     for k, q in snap["pipelines"].items()},
            "constants": {k: float(v) for k, v in sim.read(
                [i for i in ids if i not in stocks and _is_number(original[i])]).items()},
            "years": [{**b.YEAR[y]["parameters"], "erp": b.YEAR[y]["erp"]} for y in range(2027, 2037)],
        }
        opening["constants"]["Extra_Sec_places_pa"] = float(original["Extra_Sec_places_pa"])
        before = dict(sim.engine.cumulative)
        rows = {}
        for y in range(2027, 2037):
            if y > 2027:
                sim.update_parameters(b.YEAR[y]["parameters"])
            sim.advance(YEAR_WEEKS, ["Suicide_deaths"], saveper=YEAR_WEEKS)
            b.external(sim, b.ERP, b.YEAR[y]["erp"])
            if y < 2036:  # the next year's rates are in force at the boundary
                sim.update_parameters(b.YEAR[y + 1]["parameters"])
            values = sim.read(ids)
            rows[str(START + YEAR_WEEKS * (y - 2026))] = [float(values[i]) for i in ids]
        total = {k: sim.engine.cumulative[k] - before[k] for k in (*b.FLOW, "Suicides_Deaths_pw")}
    return opening, ids, rows, {"attempts": sum(total[k] for k in b.FLOW), "deaths": total["Suicides_Deaths_pw"]}


def _is_number(text):
    try:
        float(text)
        return True
    except ValueError:
        return False


def schedule(values):
    """SCHEDULE(first value, week, value, week, value...), without repeats."""
    out = [repr(values[0])]
    for i, (last, value) in enumerate(zip(values, values[1:]), 1):
        if value != last:
            out += [str(START + YEAR_WEEKS * i), repr(value)]
    return out[0] if len(out) == 1 else f"SCHEDULE({', '.join(out)})"


def patch(folder, opening):
    site = {e["id"]: e for e in site_model()["elements"]}
    eqn = {}
    for k, v in opening["stocks"].items():
        eqn[k] = repr(v)
    for k, v in opening["constants"].items():
        if float(site[k]["eqn"]) != v:
            eqn[k] = repr(int(v) if v == int(v) else v)
    for k in opening["years"][0]:
        if k != "erp":
            eqn[k] = schedule([y[k] for y in opening["years"]])
    # The effects of support and infrastructure are measured from July 2016.
    for k, e in site.items():
        for name, value in opening["initial"].items():
            if f"INIT({name})" in e["eqn"]:
                eqn[k] = e["eqn"].replace(f"INIT({name})", repr(float(value)))
    flow = site["Flow_31"]["eqn"]
    eqn["Flow_31"] = f"({flow})/52"
    ranges = {}
    with open(folder / "research/ws2026_seven/uncertainty_2026.csv", encoding="utf-8-sig", newline="") as fh:
        for row in csv.DictReader(fh):
            if row["参数名"] in site:
                ranges[row["参数名"]] = [float(row["下限"]), float(row["上限"])]
    return {
        "name": "Western Sydney model, 2026 calibration",
        "sim": {"start": float(START), "stop": float(STOP), "window": [2026.5, 2036.5]},
        "eqn": eqn,
        "fill": opening["fill"],
        "set": {"WS_General_Population": [[START + YEAR_WEEKS * (i + 1), y["erp"]]
                                          for i, y in enumerate(opening["years"])]},
        "ranges": ranges,
    }


def main(folder):
    switches = [e["id"] for e in site_model()["elements"] if e["id"].lower().endswith(SWITCH_ENDS)]
    cases = {"no policy": (), **{s: (s,) for s in switches},
             "aftercare and re-engagement": ("Post_suicide_attempt_assertive_aftercare_Off_On", "Drain_Black_Hole_On_Off")}
    with ProcessPoolExecutor(os.cpu_count()) as pool:
        done = {k: pool.submit(replay, folder, on) for k, on in cases.items()}
        done = {k: v.result() for k, v in done.items()}
    opening, ids, _, totals = done["no policy"]
    saved = json.loads((folder / "research/ws2026_retained_c1/run.json").read_text(encoding="utf-8"))["outcomes_2026_2036"]
    for k in ("attempts", "deaths"):
        if abs(totals[k] - saved[k]) > 1e-6:
            raise SystemExit(f"{k}: {totals[k]} is not the saved {saved[k]}")
    body = json.dumps(patch(folder, opening), ensure_ascii=False, separators=(",", ":"))
    (SITE / "assets/js/model-2026.js").write_text(
        "/* Generated by tools/build_calibrated_model.py. Do not edit by hand. */\n"
        f"(typeof self !== 'undefined' ? self : globalThis).CALIBRATION_2026 = {body};\n", encoding="utf-8")
    (SITE / "tests/python-reference-2026.json").write_text(json.dumps({
        "columns": ids,
        "scenarios": {k: {"on": list(cases[k]), "totals": v[3],
                          "rows": {w: r for w, r in v[2].items() if w in ("572", "780", "1040")}}
                      for k, v in done.items()}}, separators=(",", ":")), encoding="utf-8")
    for k, v in done.items():
        print(f"{k}: {v[3]['attempts']:.2f} attempts, {v[3]['deaths']:.2f} deaths")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    main(Path(sys.argv[1]).resolve())
