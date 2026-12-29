# Stochastic Suicide Control

Static site, deployed to GitHub Pages from `main`. There is no build step.

## Policies and costs

`policies.html` shows the nine priced policies one at a time: a calculator, how the price is built, and how the spending enters the model. All arithmetic is in `assets/js/policy-costs.js`, and `tests/policy-costs.test.js` checks each price against its sources. Text and source links are in `assets/js/policies.js`.

## Sandbox

`sandbox.html` is a stock-and-flow editor that runs in the page. It opens with the Western Sydney model on the original STELLA canvas layout. The "Full model" menu switches between two versions: the 2026 calibration (July 2026 to June 2036) and the original model (2018 to 2028).

| File | Purpose |
|---|---|
| `assets/js/sd-engine.js` | Simulation engine, a port of `suicide_model/engine.py` and `conveyor.py` |
| `assets/js/model-data.js` | The original model: equations, wiring and layout. Generated, do not edit |
| `assets/js/model-2026.js` | What the 2026 calibration changes: values, yearly rates, and the state on 1 July 2026. Generated, do not edit |
| `assets/js/sandbox.js` | Canvas, panels and charts |
| `tools/build_sandbox_model.py` | Regenerates `model-data.js` from the STELLA file |
| `tools/build_calibrated_model.py` | Regenerates `model-2026.js` and its test results by running the calibrated Python model |
| `tests/` | Checks the engine against results saved from the Python model |

```bash
python tools/build_sandbox_model.py "/path/to/Suicide Model"
python tools/build_calibrated_model.py "/path/to/Suicide Model"   # in that project's Python environment
node --test tests/*.test.js
```

In the 2026 version every policy starts in July 2026 at the strength of the original model.

Both versions add extra secondary places by the year. The STELLA file adds the yearly number every week (`Flow_31` lacks a division by 52), so `build_sandbox_model.py` corrects it, as `correct_capacity_units=True` does in the Python model. The policy's settings in the sandbox can switch the correction off.
