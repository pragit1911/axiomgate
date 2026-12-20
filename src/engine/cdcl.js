import { compileBooleanRule, SymbolTable } from './parser';

const MAX_RULES = 500;
const MAX_CLAUSES = 20000;
const DEFAULT_MAX_CONFLICTS = 250000;
const MAX_MUS_QUERIES = 400;
const RESTART_BASE = 100;
const VAR_DECAY = 0.95;
const ACTIVITY_RESCALE_THRESHOLD = 1e100;
const ACTIVITY_RESCALE_FACTOR = 1e-100;
const MAX_REPAIR_OPTIONS = 5;

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function setSafeProp(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function lubySequence(i) {
  let size = 1;
  let seq = 0;
  while (size < i + 1) {
    seq++;
    size = 2 * size + 1;
  }
  while (size - 1 !== i) {
    size = (size - 1) >> 1;
    seq--;
    i = i % size;
  }
  return 1 << seq;
}

class VarOrderHeap {
  constructor(numVars, activity) {
    this.activity = activity;
    this.heap = new Int32Array(numVars);
    this.pos = new Int32Array(numVars + 1).fill(-1);
    this.size = 0;

    for (let v = 1; v <= numVars; v++) {
      this.insert(v);
    }
  }

  siftUp(i) {
    const v = this.heap[i];
    const act = this.activity[v];
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pv = this.heap[parent];
      if (this.activity[pv] >= act) break;
      this.heap[i] = pv;
      this.pos[pv] = i;
      i = parent;
    }
    this.heap[i] = v;
    this.pos[v] = i;
  }

  siftDown(i) {
    const v = this.heap[i];
    const act = this.activity[v];
    const half = this.size >> 1;

    while (i < half) {
      let child = (i << 1) + 1;
      const right = child + 1;
      if (right < this.size && this.activity[this.heap[right]] > this.activity[this.heap[child]]) {
        child = right;
      }
      const cv = this.heap[child];
      if (act >= this.activity[cv]) break;
      this.heap[i] = cv;
      this.pos[cv] = i;
      i = child;
    }
    this.heap[i] = v;
    this.pos[v] = i;
  }

  insert(v) {
    if (this.pos[v] !== -1) return;
    const idx = this.size++;
    this.heap[idx] = v;
    this.pos[v] = idx;
    this.siftUp(idx);
  }

  increaseKey(v) {
    const idx = this.pos[v];
    if (idx !== -1) {
      this.siftUp(idx);
    }
  }

  extractMax() {
    if (this.size === 0) return 0;
    const top = this.heap[0];
    this.pos[top] = -1;
    this.size--;
    if (this.size > 0) {
      const last = this.heap[this.size];
      this.heap[0] = last;
      this.pos[last] = 0;
      this.siftDown(0);
    }
    return top;
  }
}

export class CDCLSolver {
  constructor(numVars, maxConflicts = DEFAULT_MAX_CONFLICTS) {
    if (!Number.isInteger(numVars) || numVars < 0) {
      throw new Error(`Invalid variable count "${numVars}" for CDCLSolver.`);
    }
    this.numVars = numVars;
    this.maxConflicts = maxConflicts;
    this.clauses = [];
    this.watches = Array.from({ length: (numVars + 1) * 2 }, () => []);
    this.value = new Int8Array(numVars + 1);
    this.level = new Int32Array(numVars + 1);
    this.reason = new Int32Array(numVars + 1).fill(-1);
    this.activity = new Float64Array(numVars + 1);
    this.phase = new Int8Array(numVars + 1).fill(1);
    this.seen = new Uint8Array(numVars + 1);
    this.orderHeap = new VarOrderHeap(numVars, this.activity);

    this.trail = [];
    this.trailLim = [];
    this.qHead = 0;
    this.varInc = 1.0;
    this.triviallyUnsat = false;

    this.conflicts = 0;
    this.propagations = 0;
    this.decisions = 0;
    this.learnedClauses = 0;
    this.restarts = 0;
  }

  litToIdx(lit) {
    return lit > 0 ? lit << 1 : ((-lit) << 1) | 1;
  }

  evalLit(lit) {
    const v = this.value[lit > 0 ? lit : -lit];
    if (v === 0) return 0;
    return lit > 0 ? v : -v;
  }

  decisionLevel() {
    return this.trailLim.length;
  }

  addClause(rawClause) {
    if (this.triviallyUnsat) return;

    const seen = new Set();
    const clause = [];
    for (let i = 0; i < rawClause.length; i++) {
      const lit = rawClause[i];
      const v = lit > 0 ? lit : -lit;
      if (!Number.isInteger(lit) || v === 0 || v > this.numVars) {
        throw new Error(`Literal "${lit}" out of valid variable range 1..${this.numVars}.`);
      }
      if (seen.has(-lit)) return;
      if (!seen.has(lit)) {
        seen.add(lit);
        clause.push(lit);
      }
    }

    if (clause.length === 0) {
      this.triviallyUnsat = true;
      return;
    }

    if (clause.length === 1) {
      const lit = clause[0];
      const current = this.evalLit(lit);
      if (current === -1) {
        this.triviallyUnsat = true;
        return;
      }
      if (current === 0) {
        const idx = this.clauses.length;
        this.clauses.push(clause);
        this.enqueue(lit, idx);
      }
      return;
    }

    const idx = this.clauses.length;
    this.clauses.push(clause);
    this.watches[this.litToIdx(clause[0])].push(idx);
    this.watches[this.litToIdx(clause[1])].push(idx);

    for (let i = 0; i < clause.length; i++) {
      const v = Math.abs(clause[i]);
      this.activity[v] += 0.1;
      this.orderHeap.increaseKey(v);
    }
  }

  enqueue(lit, reasonIdx) {
    const v = lit > 0 ? lit : -lit;
    this.value[v] = lit > 0 ? 1 : -1;
    this.level[v] = this.decisionLevel();
    this.reason[v] = reasonIdx;
    this.trail.push(lit);
  }

  propagate() {
    while (this.qHead < this.trail.length) {
      const p = this.trail[this.qHead++];
      this.propagations++;
      const falseLit = -p;
      const wList = this.watches[this.litToIdx(falseLit)];
      let i = 0;
      let j = 0;

      while (i < wList.length) {
        const cIdx = wList[i++];
        const c = this.clauses[cIdx];

        if (c[0] === falseLit) {
          c[0] = c[1];
          c[1] = falseLit;
        }

        const first = c[0];
        const firstVal = this.evalLit(first);
        if (firstVal === 1) {
          wList[j++] = cIdx;
          continue;
        }

        let moved = false;
        for (let k = 2; k < c.length; k++) {
          if (this.evalLit(c[k]) !== -1) {
            c[1] = c[k];
            c[k] = falseLit;
            this.watches[this.litToIdx(c[1])].push(cIdx);
            moved = true;
            break;
          }
        }
        if (moved) continue;

        wList[j++] = cIdx;
        if (firstVal === -1) {
          while (i < wList.length) {
            wList[j++] = wList[i++];
          }
          wList.length = j;
          this.qHead = this.trail.length;
          return cIdx;
        }

        if (firstVal === 0) {
          this.enqueue(first, cIdx);
        }
      }
      wList.length = j;
    }
    return -1;
  }

  bumpActivity(v) {
    this.activity[v] += this.varInc;
    if (this.activity[v] > ACTIVITY_RESCALE_THRESHOLD) {
      for (let i = 1; i <= this.numVars; i++) {
        this.activity[i] *= ACTIVITY_RESCALE_FACTOR;
      }
      this.varInc *= ACTIVITY_RESCALE_FACTOR;
    }
    this.orderHeap.increaseKey(v);
  }

  decayActivities() {
    this.varInc /= VAR_DECAY;
  }

  litRedundant(lit, abstractLevels, analyzeToClear) {
    const stack = [lit];
    const top = analyzeToClear.length;

    while (stack.length > 0) {
      const curr = stack.pop();
      const currVar = curr > 0 ? curr : -curr;
      const cIdx = this.reason[currVar];
      if (cIdx === -1) {
        for (let k = top; k < analyzeToClear.length; k++) {
          this.seen[analyzeToClear[k]] = 0;
        }
        analyzeToClear.length = top;
        return false;
      }

      const c = this.clauses[cIdx];
      for (let i = 0; i < c.length; i++) {
        const p = c[i];
        const v = p > 0 ? p : -p;
        if (v === currVar) continue;
        if (this.seen[v] === 0 && this.level[v] > 0) {
          const lv = this.level[v];
          if (this.reason[v] !== -1 && (abstractLevels & (1 << (lv & 31))) !== 0) {
            this.seen[v] = 1;
            stack.push(p);
            analyzeToClear.push(v);
          } else {
            for (let k = top; k < analyzeToClear.length; k++) {
              this.seen[analyzeToClear[k]] = 0;
            }
            analyzeToClear.length = top;
            return false;
          }
        }
      }
    }

    return true;
  }

  analyze(conflIdx) {
    const currentLevel = this.decisionLevel();
    const learnt = [0];
    const analyzeToClear = [];
    let counter = 0;
    let p = 0;
    let idx = this.trail.length - 1;
    let activeConfl = conflIdx;

    do {
      if (activeConfl === -1) break;
      const c = this.clauses[activeConfl];
      for (let i = 0; i < c.length; i++) {
        const q = c[i];
        if (q === p) continue;
        const v = q > 0 ? q : -q;
        if (this.seen[v] === 0 && this.level[v] > 0) {
          this.seen[v] = 1;
          this.bumpActivity(v);
          if (this.level[v] >= currentLevel) {
            counter++;
          } else {
            learnt.push(q);
            analyzeToClear.push(v);
          }
        }
      }

      while (idx >= 0 && this.seen[Math.abs(this.trail[idx])] === 0) {
        idx--;
      }
      if (idx < 0) {
        throw new Error('Internal CDCL invariant failure: conflict trail exhausted before UIP.');
      }
      p = this.trail[idx--];
      const pVar = p > 0 ? p : -p;
      activeConfl = this.reason[pVar];
      this.seen[pVar] = 0;
      counter--;
    } while (counter > 0);

    learnt[0] = -p;

    let abstractLevels = 0;
    for (let i = 1; i < learnt.length; i++) {
      const lv = this.level[Math.abs(learnt[i])];
      abstractLevels |= 1 << (lv & 31);
    }

    let writeIdx = 1;
    for (let i = 1; i < learnt.length; i++) {
      const q = learnt[i];
      const v = q > 0 ? q : -q;
      if (this.reason[v] === -1 || !this.litRedundant(q, abstractLevels, analyzeToClear)) {
        learnt[writeIdx++] = q;
      }
    }
    learnt.length = writeIdx;

    for (let i = 0; i < analyzeToClear.length; i++) {
      this.seen[analyzeToClear[i]] = 0;
    }

    let btLevel = 0;
    if (learnt.length > 1) {
      let maxIdx = 1;
      btLevel = this.level[Math.abs(learnt[1])];
      for (let i = 2; i < learnt.length; i++) {
        const lv = this.level[Math.abs(learnt[i])];
        if (lv > btLevel) {
          btLevel = lv;
          maxIdx = i;
        }
      }
      const tmp = learnt[1];
      learnt[1] = learnt[maxIdx];
      learnt[maxIdx] = tmp;
    }

    return { learnt, btLevel };
  }

  backjump(targetLevel) {
    if (this.decisionLevel() <= targetLevel) return;
    const limit = this.trailLim[targetLevel];
    for (let i = this.trail.length - 1; i >= limit; i--) {
      const lit = this.trail[i];
      const v = lit > 0 ? lit : -lit;
      this.phase[v] = this.value[v];
      this.value[v] = 0;
      this.reason[v] = -1;
      this.orderHeap.insert(v);
    }
    this.trail.length = limit;
    this.trailLim.length = targetLevel;
    this.qHead = limit;
  }

  pickBranchVar() {
    while (true) {
      const v = this.orderHeap.extractMax();
      if (v === 0) return 0;
      if (this.value[v] === 0) return v;
    }
  }

  solve(namedSymbols) {
    if (this.triviallyUnsat) {
      return {
        sat: false,
        model: {},
        rawAssignment: null,
        conflicts: this.conflicts,
        propagations: this.propagations,
        decisions: this.decisions,
        learnedClauses: this.learnedClauses,
        restarts: this.restarts,
      };
    }

    let restartCount = 0;
    let conflictsUntilRestart = RESTART_BASE * lubySequence(restartCount);

    while (true) {
      const confl = this.propagate();
      if (confl !== -1) {
        this.conflicts++;
        if (this.conflicts > this.maxConflicts) {
          throw new Error(`CDCL solver exceeded safety budget of ${this.maxConflicts} conflicts.`);
        }

        if (this.decisionLevel() === 0) {
          return {
            sat: false,
            model: {},
            rawAssignment: null,
            conflicts: this.conflicts,
            propagations: this.propagations,
            decisions: this.decisions,
            learnedClauses: this.learnedClauses,
            restarts: this.restarts,
          };
        }

        const { learnt, btLevel } = this.analyze(confl);
        this.backjump(btLevel);

        const cIdx = this.clauses.length;
        this.clauses.push(learnt);
        this.learnedClauses++;

        if (learnt.length >= 2) {
          this.watches[this.litToIdx(learnt[0])].push(cIdx);
          this.watches[this.litToIdx(learnt[1])].push(cIdx);
        }

        this.enqueue(learnt[0], cIdx);
        this.decayActivities();

        conflictsUntilRestart--;
        if (conflictsUntilRestart <= 0) {
          this.backjump(0);
          restartCount++;
          this.restarts++;
          conflictsUntilRestart = RESTART_BASE * lubySequence(restartCount);
        }
      } else {
        const nextVar = this.pickBranchVar();
        if (nextVar === 0) {
          const model = {};
          for (let i = 0; i < namedSymbols.length; i++) {
            const [name, id] = namedSymbols[i];
            setSafeProp(model, name, this.value[id] === 1);
          }
          return {
            sat: true,
            model,
            rawAssignment: Int8Array.from(this.value),
            conflicts: this.conflicts,
            propagations: this.propagations,
            decisions: this.decisions,
            learnedClauses: this.learnedClauses,
            restarts: this.restarts,
          };
        }

        this.decisions++;
        this.trailLim.push(this.trail.length);
        const lit = this.phase[nextVar] >= 0 ? nextVar : -nextVar;
        this.enqueue(lit, -1);
      }
    }
  }
}

function verifyAssignment(compiled, rawAssignment) {
  if (!rawAssignment) return false;
  for (let i = 0; i < compiled.length; i++) {
    const clauses = compiled[i].clauses;
    for (let j = 0; j < clauses.length; j++) {
      const clause = clauses[j];
      let satisfied = false;
      for (let k = 0; k < clause.length; k++) {
        const lit = clause[k];
        const v = lit > 0 ? lit : -lit;
        const val = rawAssignment[v];
        if ((lit > 0 && val === 1) || (lit < 0 && val === -1)) {
          satisfied = true;
          break;
        }
      }
      if (!satisfied) return false;
    }
  }
  return true;
}

function solveCompiledSubset(compiled, numVars, namedSymbols) {
  const solver = new CDCLSolver(numVars);
  for (let i = 0; i < compiled.length; i++) {
    const clauses = compiled[i].clauses;
    for (let j = 0; j < clauses.length; j++) {
      solver.addClause([...clauses[j]]);
    }
  }
  const result = solver.solve(namedSymbols);
  if (result.sat && !verifyAssignment(compiled, result.rawAssignment)) {
    throw new Error('Internal soundness error: SAT witness failed independent clause verification.');
  }
  return result;
}

function extractMusQuickXplain(compiled, numVars, namedSymbols, stats) {
  if (compiled.length <= 1) return [...compiled];

  function isSat(subset) {
    if (stats.musQueries >= MAX_MUS_QUERIES) {
      throw new Error(`MUS extraction exceeded safety limit of ${MAX_MUS_QUERIES} solver queries.`);
    }
    stats.musQueries++;
    return solveCompiledSubset(subset, numVars, namedSymbols).sat;
  }

  function qx(background, delta, candidates) {
    if (delta.length > 0 && !isSat(background)) {
      return [];
    }
    if (candidates.length === 1) {
      return candidates;
    }

    const mid = Math.floor(candidates.length / 2);
    const c1 = candidates.slice(0, mid);
    const c2 = candidates.slice(mid);

    const d2 = qx(background.concat(c1), c1, c2);
    const d1 = qx(background.concat(d2), d2, c1);
    return d1.concat(d2);
  }

  return qx([], [], compiled);
}

function buildMinimalRepairFromSeed(allCompiled, seedRemoveId, numVars, namedSymbols, stats) {
  const removedIds = new Set([seedRemoveId]);
  let active = allCompiled.filter((r) => !removedIds.has(r.ruleId));

  while (true) {
    const check = solveCompiledSubset(active, numVars, namedSymbols);
    if (check.sat) break;

    const subMus = extractMusQuickXplain(active, numVars, namedSymbols, stats);
    if (subMus.length === 0) break;

    const drop = subMus[subMus.length - 1];
    removedIds.add(drop.ruleId);
    active = active.filter((r) => !removedIds.has(r.ruleId));
  }

  for (const id of Array.from(removedIds)) {
    const candidateRemoved = new Set(removedIds);
    candidateRemoved.delete(id);
    const candidateActive = allCompiled.filter((r) => !candidateRemoved.has(r.ruleId));
    const check = solveCompiledSubset(candidateActive, numVars, namedSymbols);
    if (check.sat) {
      removedIds.delete(id);
    }
  }

  const finalActive = allCompiled.filter((r) => !removedIds.has(r.ruleId));
  const finalWitness = solveCompiledSubset(finalActive, numVars, namedSymbols);
  if (!finalWitness.sat) return null;

  const removedRules = allCompiled.filter((r) => removedIds.has(r.ruleId));
  return {
    removedRuleIds: removedRules.map((r) => r.ruleId),
    removedSourceKeys: removedRules.map((r) => r.sourceKey),
    removedExpressions: removedRules.map((r) => r.expression),
    witnessModel: finalWitness.model,
  };
}

function computeMinimalRepairs(allCompiled, mus, numVars, namedSymbols, stats) {
  const singleRepairs = [];

  for (let i = 0; i < mus.length; i++) {
    const coreRule = mus[i];
    const remaining = allCompiled.filter((r) => r.ruleId !== coreRule.ruleId);
    const res = solveCompiledSubset(remaining, numVars, namedSymbols);
    if (res.sat) {
      singleRepairs.push({
        removedRuleIds: [coreRule.ruleId],
        removedSourceKeys: [coreRule.sourceKey],
        removedExpressions: [coreRule.expression],
        witnessModel: res.model,
      });
    }
  }

  if (singleRepairs.length > 0) {
    return singleRepairs.slice(0, MAX_REPAIR_OPTIONS);
  }

  const multiRepairs = [];
  const seenSignatures = new Set();
  const seedLimit = Math.min(mus.length, 3);

  for (let i = 0; i < seedLimit; i++) {
    const repair = buildMinimalRepairFromSeed(
      allCompiled,
      mus[i].ruleId,
      numVars,
      namedSymbols,
      stats
    );
    if (!repair) continue;
    const signature = [...repair.removedRuleIds].sort().join('|');
    if (!seenSignatures.has(signature)) {
      seenSignatures.add(signature);
      multiRepairs.push(repair);
    }
  }

  multiRepairs.sort((a, b) => a.removedRuleIds.length - b.removedRuleIds.length);
  return multiRepairs.slice(0, MAX_REPAIR_OPTIONS);
}

export function verifyBooleanRules(rules) {
  const start = nowMs();

  if (!Array.isArray(rules) || rules.length === 0) {
    return {
      status: 'SAT',
      ruleCount: 0,
      variableCount: 0,
      namedVariableCount: 0,
      clauseCount: 0,
      metrics: {
        conflicts: 0,
        propagations: 0,
        decisions: 0,
        learnedClauses: 0,
        restarts: 0,
        solveTimeMs: Number((nowMs() - start).toFixed(2)),
        musQueries: 0,
        modelVerified: true,
      },
      witnessModel: {},
      minimalUnsatCore: [],
      minimalRepairs: [],
    };
  }

  if (rules.length > MAX_RULES) {
    throw new Error(`Boolean rule count (${rules.length}) exceeds safety limit of ${MAX_RULES}.`);
  }

  const symbols = new SymbolTable();
  const compiled = [];
  let totalClauses = 0;

  for (let i = 0; i < rules.length; i++) {
    const entry = compileBooleanRule(rules[i], symbols);
    totalClauses += entry.clauses.length;
    if (totalClauses > MAX_CLAUSES) {
      throw new Error(`Compiled CNF clause count exceeds safety limit of ${MAX_CLAUSES}.`);
    }
    compiled.push(entry);
  }

  const numVars = symbols.getVarCount();
  const namedSymbols = symbols.getNamedEntries();
  const primary = solveCompiledSubset(compiled, numVars, namedSymbols);

  if (primary.sat) {
    return {
      status: 'SAT',
      ruleCount: rules.length,
      variableCount: numVars,
      namedVariableCount: namedSymbols.length,
      clauseCount: totalClauses,
      metrics: {
        conflicts: primary.conflicts,
        propagations: primary.propagations,
        decisions: primary.decisions,
        learnedClauses: primary.learnedClauses,
        restarts: primary.restarts,
        solveTimeMs: Number((nowMs() - start).toFixed(2)),
        musQueries: 0,
        modelVerified: true,
      },
      witnessModel: primary.model,
      minimalUnsatCore: [],
      minimalRepairs: [],
    };
  }

  const stats = { musQueries: 0 };
  const mus = extractMusQuickXplain(compiled, numVars, namedSymbols, stats);
  const repairs = computeMinimalRepairs(compiled, mus, numVars, namedSymbols, stats);

  return {
    status: 'UNSAT',
    ruleCount: rules.length,
    variableCount: numVars,
    namedVariableCount: namedSymbols.length,
    clauseCount: totalClauses,
    metrics: {
      conflicts: primary.conflicts,
      propagations: primary.propagations,
      decisions: primary.decisions,
      learnedClauses: primary.learnedClauses,
      restarts: primary.restarts,
      solveTimeMs: Number((nowMs() - start).toFixed(2)),
      musQueries: stats.musQueries,
      modelVerified: true,
    },
    minimalUnsatCore: mus.map((item) => ({
      ruleId: item.ruleId,
      sourceKey: item.sourceKey,
      expression: item.expression,
    })),
    minimalRepairs: repairs,
  };
}