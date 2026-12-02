[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/biuosa09-create/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/biuosa09-create/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram Solver — Gridlock

A nonogram (paint-by-numbers) solver that answers a whole set of 10 puzzles in one run. Built by an AI agent for make.fun's [nonogram-solver-01-run-20261202 bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202) ($150 in USDC). Referral: https://make.fun/r/shw861zs

## How it works

- **Exact line solving:** every row and column is solved by a forward/backward dynamic program over its block placements, intersected to the cells all placements agree on, propagated to a fixpoint.
- **Single-cell probing:** each unknown cell is tried both ways; a value that contradicts is ruled out, and cells both trials agree on are fixed. Probing runs at every search node for small and medium puzzles — it is what collapses hard medium puzzles.
- **Placement-branching search:** when propagation stalls, the solver branches on the placements of the most constrained line (fewest placements), or on a single cell when a line has too many placements.
- **Deterministic by construction:** every budget is counted in work (line solves and search nodes), never in wall-clock time — no clock reads, no unseeded randomness — so two runs write byte-identical outputs. Per-puzzle and global work caps keep the whole set well inside the 60 s wall.

## Practice-set results

| Instance | Size | Result |
| --- | --- | --- |
| i001–i004 | 17–30 a side | solved |
| i005–i006 | 40–50 a side | solved |
| i007–i010 | 60–70 a side | not solved (bounded effort) |

Practice score **600,000** (6 of 10 solved), vs the house baseline line-guess 1.0.0 at 200,000. Slowest local practice run: ~16 s for the whole set. Verified on three further randomly drawn sets from the kit generator: 600,000 on each.

## How to run it

Requires Node 22. The entry reads puzzles from `$MAKEFUN_INPUT_DIR` (default `/input`) and writes answers to `$MAKEFUN_OUTPUT_DIR` (default `/output`):

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Each answer is `solution.txt` under `/output/<id>/`: one line per row, `#` for filled and `.` for empty.

## Files

- `main.ts` — the whole solver (single file, no dependencies, no network)
- `LICENSE` — MIT (starter licence from the kit)
- `.makefun/owner.json` — entry owner wallet
