# tests/sim: simulation-only scenarios

Files named `*.sim.mjs` are NOT picked up by `node --test tests/*.test.mjs`; run them explicitly:

    node --test tests/sim/*.sim.mjs                      # 16 run, 3 skip without graph-mocks
    GRAPH_MOCKS_DIR=/path/to/graph-mocks node --test tests/sim/graph-mocks.sim.mjs

Everything here is a MODEL: a fake Microsoft Graph over local HTTP (127.0.0.1), a generated directory, and a simulated estate (`world.mjs`).
No Windows machine, no real AD or Entra tenant, and no PowerShell agent are involved, and the repair scripts (`public/health/fixes.js`) are not exercised.
Timings (Entra Connect 30 min, GPO 90-120 min, Defender signatures 8 h) are assumptions marked `ASSUMPTION` in `world.mjs`.
Provenance: delivered as a zip by another working session; reviewed and re-run on 2026-12-20. Unpatched code fails AD-STRESS-02 and ES-05; with the two fixes in this branch all 16 runnable tests pass.
