import {
  parseBudgetAllocation,
  parseBudgetCap,
  parseDifferenceRule,
} from './parser';

const ZERO_NODE = '__ZERO__';
const EPS = 1e-9;
const CHECK_TOLERANCE = 1e-7;
const MAX_CONSTRAINTS = 2000;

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

function round6(n) {
  const rounded = Number(n.toFixed(6));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function round4(n) {
  const rounded = Number(n.toFixed(4));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function extractElementaryCycle(triggerNode, parentEdge, nodeCount) {
  let curr = triggerNode;
  for (let i = 0; i < nodeCount; i++) {
    const edge = parentEdge.get(curr);
    if (!edge) return [];
    curr = edge.from;
  }

  const visitedAt = new Map();
  const reversedEdges = [];

  for (let steps = 0; steps <= nodeCount; steps++) {
    if (visitedAt.has(curr)) {
      const cycleStart = visitedAt.get(curr);
      return reversedEdges.slice(cycleStart).reverse();
    }
    const edge = parentEdge.get(curr);
    if (!edge) return [];
    visitedAt.set(curr, reversedEdges.length);
    reversedEdges.push(edge);
    curr = edge.from;
  }

  return [];
}

function isValidNegativeCycle(cycleEdges) {
  if (cycleEdges.length === 0) return false;
  let weightSum = 0;

  for (let i = 0; i < cycleEdges.length; i++) {
    const curr = cycleEdges[i];
    const next = cycleEdges[(i + 1) % cycleEdges.length];
    if (curr.to !== next.from) return false;
    weightSum += curr.weight;
  }

  return weightSum < -EPS;
}

function verifyFeasibleAssignment(edges, distMap) {
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const fromVal = distMap.get(e.from);
    const toVal = distMap.get(e.to);
    if (fromVal === undefined || toVal === undefined) return false;
    if (toVal - fromVal > e.weight + CHECK_TOLERANCE) {
      return false;
    }
  }
  return true;
}

function solveDifferenceSystem(diffRules) {
  const edges = [];
  const nodes = new Set();

  for (let i = 0; i < diffRules.length; i++) {
    const parsed = parseDifferenceRule(diffRules[i]);
    for (let j = 0; j < parsed.length; j++) {
      const c = parsed[j];
      if (!Number.isFinite(c.bound)) {
        throw new Error(`Non-finite bound in difference rule "${c.expression}".`);
      }
      nodes.add(c.lhs);
      nodes.add(c.rhs);
      edges.push({
        from: c.rhs,
        to: c.lhs,
        weight: c.bound,
        ruleId: c.ruleId,
        sourceKey: c.sourceKey,
        expression: c.expression,
      });
      if (edges.length > MAX_CONSTRAINTS) {
        throw new Error(`Difference constraint count exceeds safety limit of ${MAX_CONSTRAINTS}.`);
      }
    }
  }

  if (edges.length === 0) {
    return {
      feasible: true,
      variableValues: {},
      negativeCycleProof: [],
      cycleWeightSum: undefined,
      constraintCount: 0,
      proofVerified: true,
    };
  }

  const nodeList = Array.from(nodes);
  const nodeCount = nodeList.length;
  const dist = new Map();
  const parentEdge = new Map();

  for (let i = 0; i < nodeCount; i++) {
    dist.set(nodeList[i], 0);
  }

  let cycleTrigger = null;

  for (let pass = 0; pass < nodeCount; pass++) {
    cycleTrigger = null;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const candidate = dist.get(e.from) + e.weight;
      if (candidate < dist.get(e.to) - EPS) {
        dist.set(e.to, candidate);
        parentEdge.set(e.to, e);
        cycleTrigger = e.to;
      }
    }
    if (cycleTrigger === null) break;
  }

  if (cycleTrigger !== null) {
    const cycleEdges = extractElementaryCycle(cycleTrigger, parentEdge, nodeCount);
    if (!isValidNegativeCycle(cycleEdges)) {
      throw new Error('Internal soundness error: detected negative cycle failed proof verification.');
    }

    const cycleWeightSum = round6(
      cycleEdges.reduce((sum, e) => sum + e.weight, 0)
    );

    return {
      feasible: false,
      variableValues: undefined,
      negativeCycleProof: cycleEdges.map((e) => ({
        ruleId: e.ruleId,
        sourceKey: e.sourceKey,
        expression: e.expression,
        from: e.from,
        to: e.to,
        weight: round6(e.weight),
      })),
      cycleWeightSum,
      constraintCount: edges.length,
      proofVerified: true,
    };
  }

  if (!verifyFeasibleAssignment(edges, dist)) {
    throw new Error('Internal soundness error: feasible schedule violated a difference constraint.');
  }

  let offset = 0;
  if (dist.has(ZERO_NODE)) {
    offset = dist.get(ZERO_NODE);
  } else {
    let minVal = Infinity;
    for (const v of dist.values()) {
      if (v < minVal) minVal = v;
    }
    offset = Number.isFinite(minVal) ? minVal : 0;
  }

  const variableValues = {};
  for (const [name, rawVal] of dist.entries()) {
    if (name === ZERO_NODE) continue;
    setSafeProp(variableValues, name, round4(rawVal - offset));
  }

  return {
    feasible: true,
    variableValues,
    negativeCycleProof: [],
    cycleWeightSum: undefined,
    constraintCount: edges.length,
    proofVerified: true,
  };
}

function solveResourceBudgets(capRules, allocRules) {
  if (capRules.length + allocRules.length > MAX_CONSTRAINTS) {
    throw new Error(`Budget rule count exceeds safety limit of ${MAX_CONSTRAINTS}.`);
  }

  const caps = capRules.map(parseBudgetCap);
  const allocs = allocRules.map(parseBudgetAllocation);

  const allocByPool = new Map();
  const capsByPool = new Map();
  const allPools = new Set();

  for (let i = 0; i < allocs.length; i++) {
    const a = allocs[i];
    allPools.add(a.pool);
    let list = allocByPool.get(a.pool);
    if (!list) {
      list = [];
      allocByPool.set(a.pool, list);
    }
    list.push(a);
  }

  for (let i = 0; i < caps.length; i++) {
    const c = caps[i];
    allPools.add(c.pool);
    let list = capsByPool.get(c.pool);
    if (!list) {
      list = [];
      capsByPool.set(c.pool, list);
    }
    list.push(c);
  }

  const budgetViolations = [];
  const poolSummaries = [];

  for (const pool of allPools) {
    const poolAllocs = allocByPool.get(pool) ?? [];
    const poolCaps = capsByPool.get(pool) ?? [];
    const totalAllocated = round6(
      poolAllocs.reduce((sum, item) => sum + item.minCost, 0)
    );

    let tightestCap = null;
    for (let i = 0; i < poolCaps.length; i++) {
      const cap = poolCaps[i];
      if (tightestCap === null || cap.limit < tightestCap.limit) {
        tightestCap = cap;
      }
      if (totalAllocated > cap.limit + EPS) {
        budgetViolations.push({
          pool,
          limit: round6(cap.limit),
          totalAllocated,
          excess: round6(totalAllocated - cap.limit),
          capRuleId: cap.ruleId,
          capSourceKey: cap.sourceKey,
          allocations: poolAllocs.map((a) => ({
            ruleId: a.ruleId,
            sourceKey: a.sourceKey,
            minCost: round6(a.minCost),
            expression: a.expression,
          })),
        });
      }
    }

    if (tightestCap === null) {
      poolSummaries.push({
        pool,
        limit: null,
        totalAllocated,
        headroom: null,
        status: 'UNCAPPED',
      });
    } else {
      const headroom = round6(tightestCap.limit - totalAllocated);
      poolSummaries.push({
        pool,
        limit: round6(tightestCap.limit),
        totalAllocated,
        headroom,
        status: headroom < -EPS ? 'EXCEEDED' : 'WITHIN_CAP',
      });
    }
  }

  return {
    budgetViolations,
    poolSummaries,
    capCount: caps.length,
    allocationCount: allocs.length,
  };
}

export function verifyQuantitativeRules(diffRules = [], capRules = [], allocRules = []) {
  const start = nowMs();

  const safeDiff = Array.isArray(diffRules) ? diffRules : [];
  const safeCaps = Array.isArray(capRules) ? capRules : [];
  const safeAllocs = Array.isArray(allocRules) ? allocRules : [];

  const diffResult = solveDifferenceSystem(safeDiff);
  const budgetResult = solveResourceBudgets(safeCaps, safeAllocs);

  const isInfeasible = !diffResult.feasible || budgetResult.budgetViolations.length > 0;

  return {
    status: isInfeasible ? 'INFEASIBLE' : 'FEASIBLE',
    variableValues: diffResult.variableValues,
    negativeCycleProof: diffResult.negativeCycleProof,
    cycleWeightSum: diffResult.cycleWeightSum,
    budgetViolations: budgetResult.budgetViolations,
    poolSummaries: budgetResult.poolSummaries,
    metrics: {
      differenceConstraintCount: diffResult.constraintCount,
      budgetCapCount: budgetResult.capCount,
      allocationCount: budgetResult.allocationCount,
      solveTimeMs: Number((nowMs() - start).toFixed(2)),
      proofVerified: diffResult.proofVerified,
    },
  };
}