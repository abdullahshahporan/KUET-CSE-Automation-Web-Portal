# Synthetic timetable benchmark

This directory contains the complete evidence for the larger synthetic check
reported in the SoftwareX manuscript. It contains no student or staff records.

- `benchmark-input.json` is the fixed 56-activity fixture.
- `benchmark.cjs` runs the implemented solver, validates its draft, runs the
  chronological baseline, and writes the two JSON evidence files.
- `baseline.cjs` contains the chronological backtracking baseline without MRV
  or forward checking.
- `benchmark-output.json` records deterministic node, backtrack, pruning,
  validation, and penalty results.
- `environment.json` records the runtime and SHA-256 hashes of the input and
  output. Wall-clock time is deliberately excluded from the comparison.

From the repository root, install the locked dependencies and run:

```sh
npm ci
npm run reproduce:benchmark
```

The fixture uses seed `20260911` and a node budget of `1000000`. The reported
comparison applies only to this fixture and budget; it is not a claim of general
superiority or production-scale performance.
