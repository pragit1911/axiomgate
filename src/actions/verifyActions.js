import crypto from 'crypto';
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { verifyBooleanRules } from '../engine/cdcl';
import { verifyQuantitativeRules } from '../engine/differenceLogic';
import { analyzeDependencyDeadlocks } from '../engine/graphAnalyzer';
import { validateRuleExpression } from '../engine/parser';

const MAX_STORED_RULES = 250;
const MAX_JIRA_SCAN_PAGES = 5;
const JIRA_PAGE_SIZE = 100;

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,19}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,19}-[1-9][0-9]{0,9}$/;
const SOURCE_KEY_RE = /^[A-Z0-9][A-Z0-9_.:-]{0,63}$/;

export function normalizeProjectKey(rawProjectKey) {
  const cleaned = String(rawProjectKey ?? '').trim().toUpperCase();
  if (!PROJECT_KEY_RE.test(cleaned)) {
    throw new Error(
      `Invalid Jira project key "${cleaned}". Expected 1-20 uppercase alphanumeric/underscore characters starting with a letter (e.g., ENG, TEL, SEC).`
    );
  }
  return cleaned;
}

export function normalizeIssueKey(rawIssueKey) {
  const cleaned = String(rawIssueKey ?? '').trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(cleaned)) {
    throw new Error(
      `Invalid Jira issue key "${cleaned}". Expected format like REL-500 or SEC-101.`
    );
  }
  return cleaned;
}

export function normalizeSourceKey(rawSourceKey) {
  const cleaned = String(rawSourceKey ?? '').trim().toUpperCase();
  if (!SOURCE_KEY_RE.test(cleaned)) {
    throw new Error(
      `Invalid source key "${cleaned}". Use letters, numbers, hyphens, dots, colons, or underscores (max 64 chars).`
    );
  }
  return cleaned;
}

function rulesStorageKey(projectKey) {
  return `axiomgate:rules:${normalizeProjectKey(projectKey)}`;
}

function makeRuleId() {
  if (typeof crypto.randomUUID === 'function') {
    return `rule_${crypto.randomUUID()}`;
  }
  return `rule_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
}

function isValidStoredRule(item) {
  return (
    item !== null &&
    typeof item === 'object' &&
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    typeof item.sourceKey === 'string' &&
    typeof item.expression === 'string' &&
    typeof item.kind === 'string'
  );
}

export async function getProjectRules(projectKey) {
  const normalizedProject = normalizeProjectKey(projectKey);
  const stored = await kvs.get(rulesStorageKey(normalizedProject));
  if (!Array.isArray(stored)) return [];
  return stored.filter(isValidStoredRule);
}

async function saveProjectRules(projectKey, rules) {
  const normalizedProject = normalizeProjectKey(projectKey);
  if (!Array.isArray(rules) || rules.length > MAX_STORED_RULES) {
    throw new Error(`Project cannot exceed ${MAX_STORED_RULES} stored formal invariants.`);
  }
  await kvs.set(rulesStorageKey(normalizedProject), rules);
}

export function evaluateRules(projectKey, rules) {
  const normalizedProject = normalizeProjectKey(projectKey);
  const safeRules = Array.isArray(rules) ? rules : [];

  const boolRules = [];
  const diffRules = [];
  const capRules = [];
  const allocRules = [];

  for (let i = 0; i < safeRules.length; i++) {
    const r = safeRules[i];
    if (r.kind === 'BOOLEAN') boolRules.push(r);
    else if (r.kind === 'DIFFERENCE') diffRules.push(r);
    else if (r.kind === 'BUDGET_CAP') capRules.push(r);
    else if (r.kind === 'BUDGET_ALLOC') allocRules.push(r);
  }

  const booleanReport = verifyBooleanRules(boolRules);
  const quantitativeReport = verifyQuantitativeRules(diffRules, capRules, allocRules);

  const overallStatus =
    booleanReport.status === 'SAT' && quantitativeReport.status === 'FEASIBLE'
      ? 'VERIFIED'
      : 'CONFLICT_DETECTED';

  return {
    projectKey: normalizedProject,
    totalRules: safeRules.length,
    overallStatus,
    booleanReport,
    quantitativeReport,
  };
}

export async function registerRule(projectKey, sourceKey, expression) {
  const normalizedProject = normalizeProjectKey(projectKey);
  const normalizedSource = normalizeSourceKey(sourceKey);
  const cleanExpr = String(expression ?? '').trim();
  const kind = validateRuleExpression(cleanExpr, normalizedSource);

  const existing = await getProjectRules(normalizedProject);

  const duplicate = existing.find(
    (r) => r.sourceKey === normalizedSource && r.expression === cleanExpr
  );
  if (duplicate) {
    return {
      rule: duplicate,
      duplicate: true,
      rules: existing,
      verification: evaluateRules(normalizedProject, existing),
    };
  }

  if (existing.length >= MAX_STORED_RULES) {
    throw new Error(
      `Project ${normalizedProject} has reached the ${MAX_STORED_RULES}-invariant storage limit.`
    );
  }

  const newRule = {
    id: makeRuleId(),
    projectKey: normalizedProject,
    sourceKey: normalizedSource,
    expression: cleanExpr,
    kind,
    createdAt: new Date().toISOString(),
  };

  const updated = [...existing, newRule];
  await saveProjectRules(normalizedProject, updated);

  return {
    rule: newRule,
    duplicate: false,
    rules: updated,
    verification: evaluateRules(normalizedProject, updated),
  };
}

export async function removeRulesByIds(projectKey, ruleIds) {
  const normalizedProject = normalizeProjectKey(projectKey);
  const idSet = new Set(
    (Array.isArray(ruleIds) ? ruleIds : [])
      .filter((id) => typeof id === 'string' && id.trim().length > 0)
      .map((id) => id.trim())
  );

  const existing = await getProjectRules(normalizedProject);
  const remaining = existing.filter((r) => !idSet.has(r.id));
  await saveProjectRules(normalizedProject, remaining);

  return {
    removedCount: existing.length - remaining.length,
    rules: remaining,
    verification: evaluateRules(normalizedProject, remaining),
  };
}

export async function clearProjectRules(projectKey) {
  const normalizedProject = normalizeProjectKey(projectKey);
  await saveProjectRules(normalizedProject, []);
  return {
    rules: [],
    verification: evaluateRules(normalizedProject, []),
  };
}

export async function runWhatIfSimulation(
  projectKey,
  proposedExpression,
  sourceKey = 'PROPOSED-CHANGE'
) {
  const normalizedProject = normalizeProjectKey(projectKey);
  const normalizedSource = normalizeSourceKey(sourceKey);
  const cleanExpr = String(proposedExpression ?? '').trim();
  const kind = validateRuleExpression(cleanExpr, normalizedSource);

  const existing = await getProjectRules(normalizedProject);
  const candidate = {
    id: 'sim_candidate',
    projectKey: normalizedProject,
    sourceKey: normalizedSource,
    expression: cleanExpr,
    kind,
    createdAt: new Date().toISOString(),
  };

  return evaluateRules(normalizedProject, [...existing, candidate]);
}

export async function seedTelecomDemo(projectKey) {
  const normalizedProject = normalizeProjectKey(projectKey);
  const now = new Date().toISOString();

  const rawEntries = [
    ['SEC-101', 'REQUIRE PROD_RELEASE => (FIPS_TLS13 & ZERO_TRUST_MTLS)'],
    ['NET-204', 'REQUIRE (PROD_RELEASE & DEEP_PACKET_INSPECTION) => (TLS_HW_OFFLOAD | PLAINTEXT_MIRROR)'],
    ['OPS-309', 'REQUIRE EDGE_FW_V48 => !TLS_HW_OFFLOAD'],
    ['COM-412', 'MUTEX(FIPS_TLS13, PLAINTEXT_MIRROR)'],
    ['REL-500', 'REQUIRE PROD_RELEASE & DEEP_PACKET_INSPECTION & EDGE_FW_V48'],
    ['NET-210', 'REQUIRE ZERO_TRUST_MTLS => CERT_ROTATION_24H'],
    ['SEC-215', 'AT_MOST_K(2, AUDIT_SIEM, PACKET_CAPTURE, TRACE_SPAN, METRIC_EXPORT)'],
    ['SLA-601', 'BUDGET(edge_p99_ms <= 15)'],
    ['FW-602', 'ALLOC(edge_p99_ms >= 6.5)'],
    ['DPI-603', 'ALLOC(edge_p99_ms >= 5.5)'],
    ['MTLS-604', 'ALLOC(edge_p99_ms >= 4.5)'],
    ['CLK-701', 'DIFF(t_dpi - t_ingress <= 4)'],
    ['CLK-702', 'DIFF(t_egress - t_dpi <= 5)'],
    ['CLK-703', 'DIFF(t_egress - t_ingress >= 11)'],
  ];

  const rules = rawEntries.map(([sourceKey, expression], idx) => {
    const kind = validateRuleExpression(expression, sourceKey);
    return {
      id: `demo_${idx + 1}_${sourceKey.toLowerCase()}`,
      projectKey: normalizedProject,
      sourceKey,
      expression,
      kind,
      createdAt: now,
    };
  });

  await saveProjectRules(normalizedProject, rules);

  return {
    rules,
    verification: evaluateRules(normalizedProject, rules),
  };
}

export async function runLiveDeadlockAnalysis(projectKey) {
  const normalizedProject = normalizeProjectKey(projectKey);
  const jql = `project = "${normalizedProject}" ORDER BY updated DESC`;

  const issueKeys = [];
  const edges = [];
  let nextPageToken = undefined;

  for (let page = 0; page < MAX_JIRA_SCAN_PAGES; page++) {
    const requestBody = {
      jql,
      maxResults: JIRA_PAGE_SIZE,
      fields: ['issuelinks'],
    };
    if (nextPageToken) {
      requestBody.nextPageToken = nextPageToken;
    }

    const response = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok) {
      throw new Error(`Jira JQL query failed with HTTP ${response.status}.`);
    }

    const data = await response.json();
    const issues = Array.isArray(data?.issues) ? data.issues : [];

    for (let i = 0; i < issues.length; i++) {
      const issue = issues[i];
      if (!issue?.key) continue;
      issueKeys.push(issue.key);

      const links = Array.isArray(issue.fields?.issuelinks) ? issue.fields.issuelinks : [];
      for (let j = 0; j < links.length; j++) {
        const link = links[j];
        const outwardLabel = String(link?.type?.outward ?? '').toLowerCase();
        const inwardLabel = String(link?.type?.inward ?? '').toLowerCase();

        if (link?.outwardIssue?.key && outwardLabel.includes('block')) {
          edges.push({
            from: issue.key,
            to: link.outwardIssue.key,
            relation: link.type?.outward || 'blocks',
          });
        }
        if (link?.inwardIssue?.key && inwardLabel.includes('blocked by')) {
          edges.push({
            from: link.inwardIssue.key,
            to: issue.key,
            relation: 'blocks',
          });
        }
      }
    }

    if (data?.isLast === true || !data?.nextPageToken) {
      break;
    }
    nextPageToken = data.nextPageToken;
  }

  return analyzeDependencyDeadlocks(issueKeys, edges);
}

export function runDemoDeadlockAnalysis() {
  const issueKeys = [
    'REL-500',
    'SEC-101',
    'NET-204',
    'OPS-309',
    'COM-412',
    'FW-602',
    'DPI-603',
    'OBS-801',
  ];
  const edges = [
    { from: 'SEC-101', to: 'NET-204', relation: 'blocks' },
    { from: 'NET-204', to: 'OPS-309', relation: 'blocks' },
    { from: 'OPS-309', to: 'SEC-101', relation: 'blocks' },
    { from: 'OPS-309', to: 'FW-602', relation: 'blocks' },
    { from: 'FW-602', to: 'DPI-603', relation: 'blocks' },
    { from: 'DPI-603', to: 'REL-500', relation: 'blocks' },
    { from: 'COM-412', to: 'REL-500', relation: 'blocks' },
    { from: 'REL-500', to: 'OBS-801', relation: 'blocks' },
  ];
  return analyzeDependencyDeadlocks(issueKeys, edges);
}

function adfParagraph(text) {
  return {
    type: 'paragraph',
    content: [{ type: 'text', text: String(text) }],
  };
}

function adfBulletList(items) {
  return {
    type: 'bulletList',
    content: items.map((line) => ({
      type: 'listItem',
      content: [adfParagraph(line)],
    })),
  };
}

function buildVerificationAdf(report) {
  const isVerified = report.overallStatus === 'VERIFIED';
  const boolRep = report.booleanReport;
  const quantRep = report.quantitativeReport;

  const content = [
    {
      type: 'heading',
      attrs: { level: 3 },
      content: [
        {
          type: 'text',
          text: `AxiomGate Formal Verification Audit — Project ${report.projectKey}`,
        },
      ],
    },
    {
      type: 'panel',
      attrs: { panelType: isVerified ? 'success' : 'error' },
      content: [
        adfParagraph(
          `Verdict: ${report.overallStatus} | Invariants: ${report.totalRules} | Boolean CDCL: ${boolRep.status} (${boolRep.clauseCount} clauses, ${boolRep.metrics.solveTimeMs}ms) | Quantitative: ${quantRep.status} (${quantRep.metrics.solveTimeMs}ms)`
        ),
      ],
    },
  ];

  const details = [];

  if (boolRep.minimalUnsatCore.length > 0) {
    const coreList = boolRep.minimalUnsatCore
      .map((item) => `${item.sourceKey} (${item.expression})`)
      .join('; ');
    details.push(`Minimal Unsatisfiable Core (MUS, ${boolRep.minimalUnsatCore.length} tickets): ${coreList}`);
  } else if (boolRep.ruleCount > 0) {
    details.push(`Boolean invariants verified satisfiable (SAT) with zero contradictions.`);
  }

  if (boolRep.minimalRepairs.length > 0) {
    const topRepair = boolRep.minimalRepairs[0];
    details.push(
      `Recommended Minimal Repair (MCS): Relax ${topRepair.removedSourceKeys.join(', ')} [${topRepair.removedExpressions.join(' ; ')}]`
    );
  }

  if (quantRep.negativeCycleProof.length > 0) {
    const chain = quantRep.negativeCycleProof
      .map((e) => `${e.sourceKey}: ${e.from} -> ${e.to} (${e.weight})`)
      .join(' | ');
    details.push(
      `Bellman-Ford Negative Cycle Proof (Sum = ${quantRep.cycleWeightSum}): ${chain}`
    );
  }

  if (quantRep.budgetViolations.length > 0) {
    for (let i = 0; i < quantRep.budgetViolations.length; i++) {
      const bv = quantRep.budgetViolations[i];
      details.push(
        `Resource Budget Violation [${bv.pool}]: allocated ${bv.totalAllocated} exceeds cap ${bv.limit} by +${bv.excess} (cap owned by ${bv.capSourceKey})`
      );
    }
  }

  if (details.length > 0) {
    content.push(adfBulletList(details));
  }

  return {
    body: {
      type: 'doc',
      version: 1,
      content,
    },
  };
}

export async function postVerificationComment(projectKey, issueKey, preferUser = true) {
  const normalizedProject = normalizeProjectKey(projectKey);
  const normalizedIssue = normalizeIssueKey(issueKey);
  const rules = await getProjectRules(normalizedProject);
  const report = evaluateRules(normalizedProject, rules);
  const adfPayload = buildVerificationAdf(report);

  const requestOptions = {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(adfPayload),
  };

  let response;
  if (preferUser) {
    try {
      response = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${normalizedIssue}/comment`, requestOptions);
    } catch {
      response = await api
        .asApp()
        .requestJira(route`/rest/api/3/issue/${normalizedIssue}/comment`, requestOptions);
    }
  } else {
    response = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${normalizedIssue}/comment`, requestOptions);
  }

  if (!response.ok) {
    throw new Error(`Failed to post Jira audit comment to ${normalizedIssue} (HTTP ${response.status}).`);
  }

  const created = await response.json().catch(() => ({}));
  return {
    ok: true,
    commentId: created?.id ?? null,
    issueKey: normalizedIssue,
    projectKey: normalizedProject,
    overallStatus: report.overallStatus,
    totalRules: report.totalRules,
  };
}

function readActionInput(payload, field) {
  if (!payload || typeof payload !== 'object') return '';
  if (typeof payload[field] === 'string') return payload[field];
  if (payload.inputs && typeof payload.inputs[field] === 'string') {
    return payload.inputs[field];
  }
  return '';
}

function formatError(err) {
  return err instanceof Error ? err.message : String(err);
}

export async function registerConstraintAction(payload) {
  try {
    const projectKey = readActionInput(payload, 'projectKey');
    const sourceKey = readActionInput(payload, 'sourceKey');
    const expression = readActionInput(payload, 'expression');

    if (!projectKey) return { ok: false, error: 'Missing required input: projectKey' };
    if (!sourceKey) return { ok: false, error: 'Missing required input: sourceKey' };
    if (!expression) return { ok: false, error: 'Missing required input: expression' };

    const result = await registerRule(projectKey, sourceKey, expression);
    return {
      ok: true,
      rule: result.rule,
      duplicate: result.duplicate,
      verification: result.verification,
    };
  } catch (err) {
    return { ok: false, error: formatError(err) };
  }
}

export async function verifyWorkspaceAction(payload) {
  try {
    const projectKey = readActionInput(payload, 'projectKey');
    if (!projectKey) return { ok: false, error: 'Missing required input: projectKey' };

    const rules = await getProjectRules(projectKey);
    const verification = evaluateRules(projectKey, rules);
    return { ok: true, verification };
  } catch (err) {
    return { ok: false, error: formatError(err) };
  }
}

export async function simulateWhatIfAction(payload) {
  try {
    const projectKey = readActionInput(payload, 'projectKey');
    const proposedExpression = readActionInput(payload, 'proposedExpression');

    if (!projectKey) return { ok: false, error: 'Missing required input: projectKey' };
    if (!proposedExpression) {
      return { ok: false, error: 'Missing required input: proposedExpression' };
    }

    const simulation = await runWhatIfSimulation(projectKey, proposedExpression);
    return { ok: true, simulation };
  } catch (err) {
    return { ok: false, error: formatError(err) };
  }
}

export async function analyzeDeadlocksAction(payload) {
  try {
    const projectKey = readActionInput(payload, 'projectKey');
    if (!projectKey) return { ok: false, error: 'Missing required input: projectKey' };

    const report = await runLiveDeadlockAnalysis(projectKey);
    return { ok: true, report };
  } catch (err) {
    return { ok: false, error: formatError(err) };
  }
}

export async function postProofAuditAction(payload) {
  try {
    const projectKey = readActionInput(payload, 'projectKey');
    const issueKey = readActionInput(payload, 'issueKey');

    if (!projectKey) return { ok: false, error: 'Missing required input: projectKey' };
    if (!issueKey) return { ok: false, error: 'Missing required input: issueKey' };

    return await postVerificationComment(projectKey, issueKey, true);
  } catch (err) {
    return { ok: false, error: formatError(err) };
  }
}