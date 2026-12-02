// Nonogram solver: exact line DP to a fixpoint, single-cell probing, then
// deterministic depth-first search branching on the placements of the most
// constrained line (or a single cell when placements are too many).
// Probing runs at every search node for small/medium puzzles (it is what
// collapses hard medium puzzles); big puzzles get a root probe only.
// Deterministic: all budgets are counted in work (line solves / search nodes),
// never in wall-clock time; no Date, no Math.random, fixed branch order.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0, FILLED = 1, EMPTY = 2;
const DEBUG = process.env.MAKEFUN_DEBUG === '1';

// Per-puzzle workspace: all scratch buffers reused, never allocated in the hot path.
function makeWS(puz) {
  const maxL = Math.max(puz.W, puz.H);
  let maxK = 0;
  for (const c of [...puz.rows, ...puz.cols]) maxK = Math.max(maxK, c.length);
  return {
    maxL, maxK, work: 0,
    eb: new Int32Array(maxL + 1), fb: new Int32Array(maxL + 1),
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    canEmpty: new Uint8Array(maxL), fillMark: new Int32Array(maxL + 1),
    rowBuf: new Int8Array(maxL), rowOut: new Int8Array(maxL),
    colBuf: new Int8Array(maxL), colOut: new Int8Array(maxL),
    cnt: new Float64Array((maxK + 1) * (maxL + 1)),
    lineBuf: new Int8Array(maxL),
  };
}

// Exact line solve: intersection of all placements consistent with `line`.
// Writes the forced cells into `out`; returns false when no placement fits.
function solveLine(ws, line, clue, out) {
  const L = line.length, k = clue.length;
  const { eb, fb, fwd, bwd, canEmpty, fillMark } = ws;
  for (let i = 0; i < L; i++) {
    eb[i + 1] = eb[i] + (line[i] === EMPTY ? 1 : 0);
    fb[i + 1] = fb[i] + (line[i] === FILLED ? 1 : 0);
  }
  const W1 = L + 1;
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  for (let i = 0; i <= L; i++) fwd[i] = fb[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1], base = j * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && eb[i] - eb[s] === 0) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  const W2 = L + 2;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = fb[L] - fb[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j], base = j * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && eb[e] - eb[i] === 0) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) { canEmpty[c] = 0; continue; }
    let ce = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { ce = 1; break; }
    }
    canEmpty[c] = ce;
  }
  for (let i = 0; i <= L; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (eb[s + len] - eb[s] !== 0) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++; fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0, e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Propagate to a fixpoint using the dirty lines. Returns {status, fixed} where
// fixed counts cells set during this call. rowDirty/colDirty are consumed (cleared).
function propagate(puz, grid, ws, rowDirty, colDirty) {
  const { W, H, rows, cols } = puz;
  let fixed = 0;
  for (let more = true; more;) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unk = 0;
      const base = y * W;
      for (let x = 0; x < W; x++) { ws.rowBuf[x] = grid[base + x]; if (ws.rowBuf[x] === UNKNOWN) unk++; }
      if (unk === 0) continue;
      ws.work++;
      if (!solveLine(ws, ws.rowBuf.subarray(0, W), rows[y], ws.rowOut)) return { status: 'contradiction', fixed };
      for (let x = 0; x < W; x++) {
        if (ws.rowOut[x] !== ws.rowBuf[x]) { grid[base + x] = ws.rowOut[x]; colDirty[x] = 1; more = true; fixed++; }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) { ws.colBuf[y] = grid[y * W + x]; if (ws.colBuf[y] === UNKNOWN) unk++; }
      if (unk === 0) continue;
      ws.work++;
      if (!solveLine(ws, ws.colBuf.subarray(0, H), cols[x], ws.colOut)) return { status: 'contradiction', fixed };
      for (let y = 0; y < H; y++) {
        if (ws.colOut[y] !== ws.colBuf[y]) { grid[y * W + x] = ws.colOut[y]; rowDirty[y] = 1; more = true; fixed++; }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { status: 'stuck', fixed };
  return { status: verify(puz, grid) ? 'solved' : 'contradiction', fixed };
}

function verify(puz, grid) {
  const { W, H, rows, cols } = puz;
  for (let y = 0; y < H; y++) if (!clueEq(lineClue(grid, y * W, W, 1), rows[y])) return false;
  for (let x = 0; x < W; x++) if (!clueEq(lineClue(grid, x, H, W), cols[x])) return false;
  return true;
}
function lineClue(grid, start, n, step) {
  const out = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (grid[start + i * step] === FILLED) run++;
    else if (run > 0) { out.push(run); run = 0; }
  }
  if (run > 0) out.push(run);
  return out;
}
function clueEq(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Single-cell probing to a fixpoint: each unknown cell tried both ways; a value
// that contradicts is ruled out; cells both trials agree on are set. Bounded by work.
function probe(puz, grid, ws, workBudget, rd, cd) {
  const { W, H } = puz;
  const startWork = ws.work;
  rd.fill(1); cd.fill(1);
  let r = propagate(puz, grid, ws, rd, cd);
  if (r.status !== 'stuck') return r.status;
  const gA = new Int8Array(grid.length), gB = new Int8Array(grid.length);
  for (let moved = true; moved;) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (ws.work - startWork > workBudget) return 'stuck';
      const y = (cell / W) | 0, x = cell % W;
      gA.set(grid); gA[cell] = FILLED;
      rd.fill(0); cd.fill(0); rd[y] = 1; cd[x] = 1;
      const rA = propagate(puz, gA, ws, rd, cd);
      if (rA.status === 'solved') { grid.set(gA); return 'solved'; }
      gB.set(grid); gB[cell] = EMPTY;
      rd.fill(0); cd.fill(0); rd[y] = 1; cd[x] = 1;
      const rB = propagate(puz, gB, ws, rd, cd);
      if (rB.status === 'solved') { grid.set(gB); return 'solved'; }
      if (ws.work - startWork > workBudget) return 'stuck';
      if (rA.status === 'contradiction' && rB.status === 'contradiction') return 'contradiction';
      let changed = false;
      if (rA.status === 'contradiction') { grid.set(gB); changed = true; }
      else if (rB.status === 'contradiction') { grid.set(gA); changed = true; }
      else if (rA.fixed > 0 || rB.fixed > 0) {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && gA[i] !== UNKNOWN && gA[i] === gB[i]) { grid[i] = gA[i]; changed = true; }
        }
        if (changed) {
          rd.fill(1); cd.fill(1);
          const rr = propagate(puz, grid, ws, rd, cd);
          if (rr.status !== 'stuck') return rr.status;
        }
      }
      if (changed) moved = true;
    }
  }
  return 'stuck';
}

// Count placements of a line consistent with known cells, capped at cap+1.
function countPlacements(ws, line, clue, cap) {
  const L = line.length, k = clue.length;
  const { eb, fb, cnt } = ws;
  for (let i = 0; i < L; i++) {
    eb[i + 1] = eb[i] + (line[i] === EMPTY ? 1 : 0);
    fb[i + 1] = fb[i] + (line[i] === FILLED ? 1 : 0);
  }
  const W1 = L + 1;
  for (let j = 1; j <= k; j++) cnt[j * W1] = 0;
  for (let i = 0; i <= L; i++) cnt[i] = fb[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1], base = j * W1;
    for (let i = 1; i <= L; i++) {
      let v = 0;
      if (line[i - 1] !== FILLED) v = cnt[base + i - 1];
      const s = i - len;
      if (s >= 0 && eb[i] - eb[s] === 0) {
        let add = 0;
        if (j === 1) add = cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) add = cnt[(j - 1) * W1 + s - 1];
        v += add;
      }
      cnt[base + i] = v > cap ? cap + 1 : v;
    }
  }
  return cnt[k * W1 + L];
}

// Enumerate all placements of a line (each an Int8Array of FILLED/EMPTY), capped at 512.
function enumPlacements(line, clue) {
  const L = line.length, k = clue.length;
  const out = [];
  const cur = new Int8Array(L).fill(EMPTY);
  const minLen = new Int32Array(k + 1);
  for (let j = k - 1; j >= 0; j--) minLen[j] = minLen[j + 1] + clue[j] + (j + 1 < k ? 1 : 0);
  const rec = (j, pos) => {
    if (j === k) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      out.push(cur.slice());
      return;
    }
    const len = clue[j];
    for (let s = pos; s + len <= L; s++) {
      if (s + minLen[j] > L) break;
      let ok = true;
      for (let i = pos; i < s; i++) if (line[i] === FILLED) { ok = false; break; }
      if (!ok) break;
      for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      if (j + 1 < k && line[s + len] === FILLED) continue;
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      rec(j + 1, s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = EMPTY;
      if (out.length > 512) return;
    }
  };
  rec(0, 0);
  return out;
}

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [W, H] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + H).map(clue);
  const cols = lines.slice(1 + H, 1 + H + W).map(clue);
  return { W, H, rows, cols };
}

function gridText(puz, grid) {
  const out = [];
  for (let y = 0; y < puz.H; y++) {
    let row = '';
    for (let x = 0; x < puz.W; x++) row += grid[y * puz.W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Solve one puzzle. Budgets are work counts only (line solves / search nodes).
// cfg: {nodeBudget, workCap, rootProbe, midProbe, deepProbe, probeNodes}
function solvePuzzle(puz, cfg) {
  const { W, H } = puz;
  const ws = makeWS(puz);
  const rd = new Uint8Array(H), cd = new Uint8Array(W);
  const isBig = W * H > 2500;
  let nodes = 0;

  const chooseLine = (grid) => {
    const CAP = 64;
    let best = null;
    for (let y = 0; y < H; y++) {
      let unk = 0;
      for (let x = 0; x < W; x++) { ws.lineBuf[x] = grid[y * W + x]; if (ws.lineBuf[x] === UNKNOWN) unk++; }
      if (unk === 0) continue;
      const c = countPlacements(ws, ws.lineBuf.subarray(0, W), puz.rows[y], CAP);
      if (c > 1 && (!best || c < best.count || (c === best.count && unk < best.unknowns))) {
        best = { isRow: true, idx: y, count: c, unknowns: unk };
        if (c === 2) return best;
      }
    }
    for (let x = 0; x < W; x++) {
      let unk = 0;
      for (let y = 0; y < H; y++) { ws.lineBuf[y] = grid[y * W + x]; if (ws.lineBuf[y] === UNKNOWN) unk++; }
      if (unk === 0) continue;
      const c = countPlacements(ws, ws.lineBuf.subarray(0, H), puz.cols[x], CAP);
      if (c > 1 && (!best || c < best.count || (c === best.count && unk < best.unknowns))) {
        best = { isRow: false, idx: x, count: c, unknowns: unk };
        if (c === 2) return best;
      }
    }
    return best;
  };

  const branchCell = (grid) => {
    let best = -1, bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0, first = -1;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    for (let x = 0; x < W; x++) {
      let n = 0, first = -1;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    return best;
  };

  const solve = (g, rdy, cdy, depth) => {
    if (nodes >= cfg.nodeBudget || ws.work >= cfg.workCap) return null;
    nodes++;
    let st;
    const useProbe = cfg.probeNodes && (isBig ? depth === 0 : true);
    if (useProbe) {
      const want = depth === 0 ? cfg.rootProbe : depth <= 2 ? cfg.midProbe : cfg.deepProbe;
      const budget = Math.min(want, cfg.workCap - ws.work);
      if (budget <= 0) return null;
      st = probe(puz, g, ws, budget, rdy, cdy);
    } else {
      st = propagate(puz, g, ws, rdy, cdy).status;
    }
    if (st === 'solved') return g;
    if (st === 'contradiction' || nodes >= cfg.nodeBudget || ws.work >= cfg.workCap) return null;
    // Big puzzles never have a line with few placements: branch on a cell directly.
    const choice = isBig ? null : chooseLine(g);
    if (choice && choice.count <= 64) {
      const line = new Int8Array(choice.isRow ? W : H);
      if (choice.isRow) for (let x = 0; x < W; x++) line[x] = g[choice.idx * W + x];
      else for (let y = 0; y < H; y++) line[y] = g[y * W + choice.idx];
      const placements = enumPlacements(line, choice.isRow ? puz.rows[choice.idx] : puz.cols[choice.idx]);
      for (const p of placements) {
        const g2 = g.slice();
        const r2 = new Uint8Array(H), c2 = new Uint8Array(W);
        if (choice.isRow) {
          for (let x = 0; x < W; x++) g2[choice.idx * W + x] = p[x];
          r2[choice.idx] = 1; c2.fill(1);
        } else {
          for (let y = 0; y < H; y++) g2[y * W + choice.idx] = p[y];
          c2[choice.idx] = 1; r2.fill(1);
        }
        const r = solve(g2, r2, c2, depth + 1);
        if (r) return r;
        if (nodes >= cfg.nodeBudget || ws.work >= cfg.workCap) return null;
      }
      return null;
    }
    const cell = branchCell(g);
    if (cell < 0) return null;
    const cy = (cell / W) | 0, cx = cell % W;
    for (const v of [FILLED, EMPTY]) {
      const g2 = g.slice();
      g2[cell] = v;
      const r2 = new Uint8Array(H), c2 = new Uint8Array(W);
      r2[cy] = 1; c2[cx] = 1;
      const r = solve(g2, r2, c2, depth + 1);
      if (r) return r;
      if (nodes >= cfg.nodeBudget || ws.work >= cfg.workCap) return null;
    }
    return null;
  };

  const grid = new Int8Array(W * H);
  const rd0 = new Uint8Array(H), cd0 = new Uint8Array(W);
  const solved = solve(grid, rd0, cd0, 0);
  return { grid: solved ?? grid, solved: !!solved, nodes, work: ws.work };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Global work pool (line solves) across the set: later puzzles get their caps
// scaled down when the pool runs low, but never below a floor, so no puzzle
// is starved of its root probe.
const GLOBAL_WORK_CAP = 900000;
let globalWorkUsed = 0;
for (const id of readdirSync(I).sort()) {
  const puz = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const n = puz.W * puz.H;
  const tier = n <= 900 ? 'small' : n <= 2500 ? 'medium' : 'big';
  const base = {
    small: { nodeBudget: 20000, workCap: 150000, rootProbe: 150000, midProbe: 60000, deepProbe: 20000, probeNodes: true },
    medium: { nodeBudget: 20000, workCap: 400000, rootProbe: 300000, midProbe: 100000, deepProbe: 30000, probeNodes: true },
    big: { nodeBudget: 300, workCap: 40000, rootProbe: 30000, midProbe: 0, deepProbe: 0, probeNodes: true },
  }[tier];
  const floor = { small: 60000, medium: 100000, big: 30000 }[tier];
  const remaining = GLOBAL_WORK_CAP - globalWorkUsed;
  const cfg = { ...base, workCap: Math.max(floor, Math.min(base.workCap, remaining)) };
  const { grid, solved, nodes, work } = solvePuzzle(puz, cfg);
  globalWorkUsed += work;
  if (DEBUG) console.error(id, puz.W + 'x' + puz.H, tier, 'solved=' + solved, 'nodes=' + nodes, 'work=' + work, 'globalWork=' + globalWorkUsed);
  const outDir = join(O, id);
  mkdirSync(outDir, { recursive: true });
  const dest = join(outDir, 'solution.txt');
  rmSync(dest, { force: true });
  writeFileSync(dest, gridText(puz, grid));
}
