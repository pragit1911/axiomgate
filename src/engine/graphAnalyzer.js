const MAX_NODES = 2000;
const MAX_EDGES = 10000;
const MAX_KEY_LENGTH = 64;
const MAX_BLAST_RANKING = 15;
const MAX_SINGLE_EDGE_CHECKS = 200;

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function normalizeKey(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_KEY_LENGTH) return '';
  return trimmed;
}

function edgeKey(from, to) {
  return `${from}\u0000${to}`;
}

function buildGraph(issueKeys, edges) {
  const adj = new Map();
  const edgeRelations = new Map();
  let uniqueEdgeCount = 0;

  if (Array.isArray(issueKeys)) {
    for (let i = 0; i < issueKeys.length; i++) {
      const key = normalizeKey(issueKeys[i]);
      if (!key) continue;
      if (!adj.has(key)) {
        if (adj.size >= MAX_NODES) {
          throw new Error(`Dependency graph exceeds safety limit of ${MAX_NODES} issues.`);
        }
        adj.set(key, new Set());
      }
    }
  }

  if (Array.isArray(edges)) {
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e || typeof e !== 'object') continue;
      const from = normalizeKey(e.from);
      const to = normalizeKey(e.to);
      if (!from || !to) continue;

      if (!adj.has(from)) {
        if (adj.size >= MAX_NODES) {
          throw new Error(`Dependency graph exceeds safety limit of ${MAX_NODES} issues.`);
        }
        adj.set(from, new Set());
      }
      if (!adj.has(to)) {
        if (adj.size >= MAX_NODES) {
          throw new Error(`Dependency graph exceeds safety limit of ${MAX_NODES} issues.`);
        }
        adj.set(to, new Set());
      }

      const neighbors = adj.get(from);
      if (!neighbors.has(to)) {
        if (uniqueEdgeCount >= MAX_EDGES) {
          throw new Error(`Dependency graph exceeds safety limit of ${MAX_EDGES} edges.`);
        }
        neighbors.add(to);
        uniqueEdgeCount++;
        const rel = typeof e.relation === 'string' && e.relation.trim() ? e.relation.trim() : 'blocks';
        edgeRelations.set(edgeKey(from, to), rel);
      }
    }
  }

  return { adj, edgeRelations, uniqueEdgeCount };
}

function computeTarjanSCCs(adj) {
  let currentIndex = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const tarjanStack = [];
  const sccs = [];

  for (const startNode of adj.keys()) {
    if (indices.has(startNode)) continue;

    const callStack = [
      {
        node: startNode,
        neighbors: Array.from(adj.get(startNode)),
        nextIdx: 0,
      },
    ];

    indices.set(startNode, currentIndex);
    lowlink.set(startNode, currentIndex);
    currentIndex++;
    tarjanStack.push(startNode);
    onStack.add(startNode);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      const v = frame.node;

      if (frame.nextIdx < frame.neighbors.length) {
        const w = frame.neighbors[frame.nextIdx++];
        if (!indices.has(w)) {
          indices.set(w, currentIndex);
          lowlink.set(w, currentIndex);
          currentIndex++;
          tarjanStack.push(w);
          onStack.add(w);
          callStack.push({
            node: w,
            neighbors: Array.from(adj.get(w) ?? []),
            nextIdx: 0,
          });
        } else if (onStack.has(w)) {
          const wIndex = indices.get(w);
          if (wIndex < lowlink.get(v)) {
            lowlink.set(v, wIndex);
          }
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1].node;
          const vLow = lowlink.get(v);
          if (vLow < lowlink.get(parent)) {
            lowlink.set(parent, vLow);
          }
        }

        if (lowlink.get(v) === indices.get(v)) {
          const component = [];
          while (true) {
            const w = tarjanStack.pop();
            onStack.delete(w);
            component.push(w);
            if (w === v) break;
          }
          sccs.push(component);
        }
      }
    }
  }

  return sccs;
}

function isVerifiedDirectedCycle(cycle, adj) {
  if (!Array.isArray(cycle) || cycle.length === 0) return false;
  for (let i = 0; i < cycle.length; i++) {
    const u = cycle[i];
    const v = cycle[(i + 1) % cycle.length];
    if (!adj.get(u)?.has(v)) return false;
  }
  return true;
}

function extractDirectedCycle(sccNodes, adj) {
  if (sccNodes.length === 1) {
    const solo = sccNodes[0];
    return adj.get(solo)?.has(solo) ? [solo] : [];
  }

  const sccSet = new Set(sccNodes);
  const ordered = [...sccNodes].sort();
  const start = ordered[0];

  const parent = new Map();
  const queue = [];
  let head = 0;

  for (const next of adj.get(start) ?? []) {
    if (!sccSet.has(next)) continue;
    if (next === start) return [start];
    if (!parent.has(next)) {
      parent.set(next, start);
      queue.push(next);
    }
  }

  let closingNode = null;
  while (head < queue.length && closingNode === null) {
    const curr = queue[head++];
    for (const next of adj.get(curr) ?? []) {
      if (!sccSet.has(next)) continue;
      if (next === start) {
        closingNode = curr;
        break;
      }
      if (!parent.has(next)) {
        parent.set(next, curr);
        queue.push(next);
      }
    }
  }

  if (closingNode === null) return [];

  const cycle = [closingNode];
  let curr = closingNode;
  while (curr !== start) {
    curr = parent.get(curr);
    if (curr === undefined) return [];
    cycle.push(curr);
  }
  cycle.reverse();

  if (!isVerifiedDirectedCycle(cycle, adj)) {
    throw new Error('Internal soundness error: extracted deadlock cycle failed edge verification.');
  }

  return cycle;
}

function isSubgraphAcyclic(nodes, adj, excludedEdges) {
  const nodeSet = new Set(nodes);
  const inDegree = new Map();

  for (let i = 0; i < nodes.length; i++) {
    inDegree.set(nodes[i], 0);
  }

  for (let i = 0; i < nodes.length; i++) {
    const u = nodes[i];
    for (const v of adj.get(u) ?? []) {
      if (!nodeSet.has(v)) continue;
      if (excludedEdges.has(edgeKey(u, v))) continue;
      inDegree.set(v, inDegree.get(v) + 1);
    }
  }

  const queue = [];
  for (const [node, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(node);
  }

  let visited = 0;
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    visited++;
    for (const v of adj.get(u) ?? []) {
      if (!nodeSet.has(v)) continue;
      if (excludedEdges.has(edgeKey(u, v))) continue;
      const nextDeg = inDegree.get(v) - 1;
      inDegree.set(v, nextDeg);
      if (nextDeg === 0) queue.push(v);
    }
  }

  return visited === nodes.length;
}

function findMinimalBreaksForSCC(sccNodes, adj, edgeRelations) {
  const sccSet = new Set(sccNodes);
  const internalEdges = [];

  for (let i = 0; i < sccNodes.length; i++) {
    const u = sccNodes[i];
    for (const v of adj.get(u) ?? []) {
      if (sccSet.has(v)) {
        internalEdges.push({ from: u, to: v, key: edgeKey(u, v) });
      }
    }
  }

  if (internalEdges.length === 0) return [];

  const inDeg = new Map();
  const outDeg = new Map();
  for (let i = 0; i < sccNodes.length; i++) {
    inDeg.set(sccNodes[i], 0);
    outDeg.set(sccNodes[i], 0);
  }
  for (let i = 0; i < internalEdges.length; i++) {
    const e = internalEdges[i];
    outDeg.set(e.from, outDeg.get(e.from) + 1);
    inDeg.set(e.to, inDeg.get(e.to) + 1);
  }

  internalEdges.sort((a, b) => {
    const scoreA = inDeg.get(a.from) * outDeg.get(a.to);
    const scoreB = inDeg.get(b.from) * outDeg.get(b.to);
    if (scoreB !== scoreA) return scoreB - scoreA;
    if (a.from !== b.from) return a.from.localeCompare(b.from);
    return a.to.localeCompare(b.to);
  });

  const singleCheckLimit = Math.min(internalEdges.length, MAX_SINGLE_EDGE_CHECKS);
  for (let i = 0; i < singleCheckLimit; i++) {
    const candidate = internalEdges[i];
    const excluded = new Set([candidate.key]);
    if (isSubgraphAcyclic(sccNodes, adj, excluded)) {
      return [
        {
          from: candidate.from,
          to: candidate.to,
          relation: edgeRelations.get(candidate.key) ?? 'blocks',
          reason: `Removing this single link breaks the entire ${sccNodes.length}-issue deadlock.`,
        },
      ];
    }
  }

  const excluded = new Set();
  const chosen = [];

  for (let i = 0; i < internalEdges.length; i++) {
    if (isSubgraphAcyclic(sccNodes, adj, excluded)) break;
    const candidate = internalEdges[i];
    excluded.add(candidate.key);
    chosen.push(candidate);
  }

  const minimal = [];
  for (let i = chosen.length - 1; i >= 0; i--) {
    const candidate = chosen[i];
    excluded.delete(candidate.key);
    if (!isSubgraphAcyclic(sccNodes, adj, excluded)) {
      excluded.add(candidate.key);
      minimal.push(candidate);
    }
  }
  minimal.reverse();

  return minimal.map((e) => ({
    from: e.from,
    to: e.to,
    relation: edgeRelations.get(e.key) ?? 'blocks',
    reason: `Part of a minimal ${minimal.length}-link cut that makes this ${sccNodes.length}-issue deadlock acyclic.`,
  }));
}

function computeBlastRadiusRanking(adj, deadlockNodes) {
  const ranking = [];

  for (const startNode of adj.keys()) {
    const visited = new Set();
    const queue = [];

    for (const next of adj.get(startNode)) {
      if (next !== startNode && !visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      for (const next of adj.get(curr) ?? []) {
        if (next !== startNode && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }

    ranking.push({
      issueKey: startNode,
      transitiveBlockedCount: visited.size,
      directBlocksCount: adj.get(startNode).size,
      inDeadlock: deadlockNodes.has(startNode),
    });
  }

  ranking.sort((a, b) => {
    if (a.inDeadlock !== b.inDeadlock) return a.inDeadlock ? -1 : 1;
    if (b.transitiveBlockedCount !== a.transitiveBlockedCount) {
      return b.transitiveBlockedCount - a.transitiveBlockedCount;
    }
    if (b.directBlocksCount !== a.directBlocksCount) {
      return b.directBlocksCount - a.directBlocksCount;
    }
    return a.issueKey.localeCompare(b.issueKey);
  });

  return ranking.slice(0, MAX_BLAST_RANKING);
}

export function analyzeDependencyDeadlocks(issueKeys = [], edges = []) {
  const start = nowMs();
  const { adj, edgeRelations, uniqueEdgeCount } = buildGraph(issueKeys, edges);

  const sccs = computeTarjanSCCs(adj);
  const deadlockCycles = [];
  const deadlockComponents = [];
  const deadlockNodes = new Set();
  const recommendedBreaks = [];
  const allBreakKeys = new Set();

  for (let i = 0; i < sccs.length; i++) {
    const comp = sccs[i];
    const isSelfLoop = comp.length === 1 && (adj.get(comp[0])?.has(comp[0]) ?? false);
    if (comp.length <= 1 && !isSelfLoop) continue;

    const compSet = new Set(comp);
    let internalEdgeCount = 0;
    for (let j = 0; j < comp.length; j++) {
      const node = comp[j];
      deadlockNodes.add(node);
      for (const target of adj.get(node) ?? []) {
        if (compSet.has(target)) internalEdgeCount++;
      }
    }

    const cycle = extractDirectedCycle(comp, adj);
    if (cycle.length > 0) {
      deadlockCycles.push(cycle);
    }

    deadlockComponents.push({
      nodes: [...comp].sort(),
      internalEdgeCount,
    });

    const breaks = findMinimalBreaksForSCC(comp, adj, edgeRelations);
    for (let j = 0; j < breaks.length; j++) {
      recommendedBreaks.push(breaks[j]);
      allBreakKeys.add(edgeKey(breaks[j].from, breaks[j].to));
    }
  }

  const allNodes = Array.from(adj.keys());
  const breaksVerified = isSubgraphAcyclic(allNodes, adj, allBreakKeys);
  if (!breaksVerified) {
    throw new Error('Internal soundness error: recommended deadlock breaks did not yield an acyclic graph.');
  }

  const blastRadiusRanking = computeBlastRadiusRanking(adj, deadlockNodes);

  return {
    status: deadlockCycles.length > 0 ? 'DEADLOCK_DETECTED' : 'ACYCLIC',
    totalIssues: adj.size,
    totalEdges: uniqueEdgeCount,
    deadlockCycles,
    deadlockComponents,
    recommendedBreaks,
    blastRadiusRanking,
    metrics: {
      sccCount: sccs.length,
      deadlockNodeCount: deadlockNodes.size,
      solveTimeMs: Number((nowMs() - start).toFixed(2)),
      breaksVerified,
    },
  };
}