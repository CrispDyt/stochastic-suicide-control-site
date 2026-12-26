#!/usr/bin/env python3
"""Turn the STELLA/XMILE model into assets/js/model-data.js for the sandbox.

    python tools/build_sandbox_model.py "/path/to/Suicide Model"

Reads WW_v712_pysd_if2_dt_clean.stmx (equations, stock/flow wiring, original
canvas layout) and name_mapping.csv (the labels shown on the STELLA canvas).
Standard library only. Re-run it whenever the STELLA model changes.
"""
import csv
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

NS = "{http://docs.oasis-open.org/xmile/ns/XMILE/v1.0}"
OUT = Path(__file__).resolve().parents[1] / "assets" / "js" / "model-data.js"
DT_LITERAL = "0.038461538461538464"  # 1/26, written into the PySD copy in place of DT


# The right of the STELLA canvas holds scratch work and yearly summaries. It is
# not shown.
SCRATCH_X = 3000
# Elements there that nothing else uses. The rest feeds the model or the charts,
# so it is kept with "hidden": true.
UNUSED = {"annual_attempts", "weekly_attempts", "annual_suicides", "Suicide_rate_per_100K",
          "becoming_distressed", "No_Follow_up", "Pop_Proj", "Proj_time"}


def tag(el):
    return el.tag.rsplit("}", 1)[-1]


def key(name):
    return re.sub(r"_+", "_", re.sub(r"[^a-z0-9_]+", "_", name.lower())).strip("_")


def eqn_text(text):
    text = " ".join((text or "0").split())
    text = text.replace(f"({DT_LITERAL})", "DT").replace(DT_LITERAL, "DT")
    return text.replace("if_then_else(", "IF_THEN_ELSE(")


def num(value):
    value = round(float(value), 2)
    return int(value) if value == int(value) else value


def centre(el, default=(0, 0)):
    """XMILE positions are centres, or top-left corners when a size is given."""
    x, y = float(el.get("x")), float(el.get("y"))
    if el.get("width"):
        x += float(el.get("width")) / 2
        y += float(el.get("height")) / 2
    return num(x), num(y)


def build(folder):
    root = ET.parse(folder / "WW_v712_pysd_if2_dt_clean.stmx").getroot()
    model = root.find(NS + "model")
    view = model.find(NS + "views").find(NS + "view")
    with open(folder / "name_mapping.csv", encoding="utf-8-sig", newline="") as fh:
        labels = {}
        for row in csv.DictReader(fh):
            text = row["original_name_attr"].replace("\\n", "\n").replace("\\\\", "/").replace("\\", "/")
            labels.setdefault(key(row["pysd_safe_name"]), text)

    elements, by_key, groups = [], {}, {}
    for el in model.find(NS + "variables"):
        kind = tag(el)
        if kind == "group":
            groups[el.get("name")] = [e.get("name") for e in el.iter(NS + "entity")]
            continue
        if kind not in ("stock", "flow", "aux"):
            continue
        name = el.get("name")
        item = {"id": name, "type": kind, "name": name, "eqn": eqn_text(el.findtext(NS + "eqn"))}
        label = labels.get(key(name))
        if label and label != name.replace("_", " "):
            item["label"] = label
        doc = el.findtext(NS + "doc")
        if doc and doc.strip():
            item["doc"] = doc.strip()
        if kind == "stock":
            item["inflows"] = [f.text for f in el.findall(NS + "inflow")]
            item["outflows"] = [f.text for f in el.findall(NS + "outflow")]
            conveyor = el.find(NS + "conveyor")
            if conveyor is not None:
                item["conveyor"] = eqn_text(conveyor.findtext(NS + "len"))
            elif el.find(NS + "non_negative") is None:
                raise ValueError(f"{name}: stocks that may go negative are not supported")
        if kind == "flow":
            if el.find(NS + "non_negative") is None:
                raise ValueError(f"{name}: two-way flows are not supported")
            if el.find(NS + "leak") is not None:
                item["leak"] = True
        gf = el.find(NS + "gf")
        if gf is not None:
            xs, ys = gf.find(NS + "xscale"), gf.find(NS + "yscale")
            item["gf"] = {
                "x0": float(xs.get("min")), "x1": float(xs.get("max")),
                "y0": float(ys.get("min")), "y1": float(ys.get("max")),
                "y": [float(v) for v in gf.findtext(NS + "ypts").split(",")],
            }
        if name == "Flow_31":
            # The STELLA file adds the yearly number of secondary places every week.
            # Same fix as correct_capacity_units=True in the Python model.
            item["eqn"] = f"({item['eqn']})/52"
        elements.append(item)
        by_key[key(name)] = item

    ghosts, links, frames, uid_to_id = [], [], [], {}
    for el in view:
        kind = tag(el)
        if kind in ("stock", "flow", "aux"):
            item = by_key[key(el.get("name"))]
            item["x"], item["y"] = centre(el)
            if el.get("label_side"):
                item["side"] = el.get("label_side")
            pts = el.find(NS + "pts")
            if pts is not None:
                item["pts"] = [[num(p.get("x")), num(p.get("y"))] for p in pts]
        elif kind == "alias":
            of = by_key[key(el.findtext(NS + "of"))]
            x, y = centre(el)
            ghost = {"id": "g" + el.get("uid"), "of": of["id"], "x": x, "y": y}
            if el.get("label_side"):
                ghost["side"] = el.get("label_side")
            ghosts.append(ghost)
            uid_to_id[el.get("uid")] = ghost["id"]
        elif kind == "group":
            frames.append({"id": "f%d" % len(frames), "name": el.get("name").replace("\\n", " "),
                           "x": num(el.get("x")), "y": num(el.get("y")),
                           "w": num(el.get("width")), "h": num(el.get("height")),
                           "members": [by_key[key(n)]["id"] for n in groups.get(el.get("name"), [])]})

    def end(el):
        alias = el.find(NS + "alias")
        return uid_to_id[alias.get("uid")] if alias is not None else by_key[key(el.text)]["id"]

    for el in view.findall(NS + "connector"):
        links.append({"from": end(el.find(NS + "from")), "to": end(el.find(NS + "to")),
                      "angle": num(el.get("angle", 0))})

    missing = [e["id"] for e in elements if "x" not in e]
    if missing:
        raise ValueError(f"No canvas position for {missing}")

    removed = {"elements": sorted(UNUSED),
               "ghosts": [g["id"] for g in ghosts if g["x"] > SCRATCH_X],
               "frames": [f["id"] for f in frames if f["x"] > SCRATCH_X], "beyond": SCRATCH_X}
    elements = [e for e in elements if e["id"] not in UNUSED]
    for e in elements:
        words = set(re.findall(r"\w+", e["eqn"] + " " + e.get("conveyor", "")))
        if words & UNUSED:
            raise ValueError(f"{e['id']} uses a removed element")
        if e["x"] > SCRATCH_X:
            e["hidden"] = True
    ghosts = [g for g in ghosts if g["x"] <= SCRATCH_X]
    frames = [f for f in frames if f["x"] <= SCRATCH_X]
    shown = {e["id"] for e in elements if not e.get("hidden")} | {g["id"] for g in ghosts}
    links = [k for k in links if k["from"] in shown and k["to"] in shown]
    specs = root.find(NS + "sim_specs")
    dt = specs.find(NS + "dt")
    steps = float(dt.text) if dt.get("reciprocal") == "true" else 1 / float(dt.text)
    return {
        "name": "Western Sydney model (WW v7.12)",
        "sim": {"start": float(specs.findtext(NS + "start")), "stop": float(specs.findtext(NS + "stop")),
                "stepsPerUnit": int(steps), "unit": "week", "epoch": 2016.5, "unitsPerYear": 52},
        "elements": elements, "ghosts": ghosts, "links": links, "frames": frames, "removed": removed,
    }


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    data = build(Path(sys.argv[1]))
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    OUT.write_text("/* Generated by tools/build_sandbox_model.py. Do not edit by hand. */\n"
                   "(typeof self !== 'undefined' ? self : globalThis).ANDREW_MODEL = " + body + ";\n",
                   encoding="utf-8")
    print(f"{OUT}: {len(data['elements'])} elements, {len(data['ghosts'])} ghosts, "
          f"{len(data['links'])} connectors, {len(data['frames'])} frames")
