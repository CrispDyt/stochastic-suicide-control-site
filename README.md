# Stochastic Suicide Control

Static site, deployed to GitHub Pages from `main`. There is no build step.

## Sandbox

`sandbox.html` is a stock-and-flow editor that runs in the page. It opens with the Western Sydney STELLA model on its original canvas layout.

| File | Purpose |
|---|---|
| `assets/js/sd-engine.js` | Simulation engine, a port of `suicide_model/engine.py` and `conveyor.py` |
| `assets/js/model-data.js` | The model: equations, wiring and layout. Generated, do not edit |
| `assets/js/sandbox.js` | Canvas, panels and charts |
| `tools/build_sandbox_model.py` | Regenerates `model-data.js` from the STELLA file |
| `tests/` | Checks the engine against results saved from the Python model |

```bash
python tools/build_sandbox_model.py "/path/to/Suicide Model"
node --test tests/*.test.js
```
