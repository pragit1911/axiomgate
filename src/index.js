import Resolver from '@forge/resolver';
import {
  clearProjectRules,
  evaluateRules,
  getProjectRules,
  normalizeIssueKey,
  normalizeProjectKey,
  postVerificationComment,
  registerRule,
  removeRulesByIds,
  runDemoDeadlockAnalysis,
  runLiveDeadlockAnalysis,
  runWhatIfSimulation,
  seedTelecomDemo,
} from './actions/verifyActions';

const MAX_DELETE_BATCH = 250;

const resolver = new Resolver();

function resolveProjectKey(context, payload) {
  const ctxKey = context?.extension?.project?.key;
  const fallbackKey = payload?.projectKey;
  return normalizeProjectKey(ctxKey || fallbackKey || 'DEMO');
}

function resolveTargetIssueKey(context, payload, projectKey) {
  const ctxIssue = context?.extension?.issue?.key;
  const requestedIssue = payload?.issueKey;
  const raw = ctxIssue || requestedIssue;

  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Provide a valid Jira issue key (e.g., TEL-1) or open AxiomGate inside an issue panel.');
  }

  const normalizedIssue = normalizeIssueKey(raw);
  if (!normalizedIssue.startsWith(`${projectKey}-`)) {
    throw new Error(
      `Target issue "${normalizedIssue}" does not belong to active project "${projectKey}".`
    );
  }

  return normalizedIssue;
}

function formatError(err) {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'An unexpected verification error occurred.';
}

function defineSafe(name, handler) {
  resolver.define(name, async (req) => {
    try {
      const data = await handler({
        payload: req?.payload && typeof req.payload === 'object' ? req.payload : {},
        context: req?.context && typeof req.context === 'object' ? req.context : {},
      });
      return { ok: true, ...data };
    } catch (err) {
      return { ok: false, error: formatError(err) };
    }
  });
}

defineSafe('getProjectState', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const rules = await getProjectRules(projectKey);
  const verification = evaluateRules(projectKey, rules);
  return { projectKey, rules, verification };
});

defineSafe('addRule', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const defaultSource = context?.extension?.issue?.key || `${projectKey}-101`;
  const sourceKey =
    typeof payload.sourceKey === 'string' && payload.sourceKey.trim()
      ? payload.sourceKey
      : defaultSource;
  const expression = typeof payload.expression === 'string' ? payload.expression : '';

  const { rule, duplicate, rules, verification } = await registerRule(
    projectKey,
    sourceKey,
    expression
  );

  return {
    projectKey,
    added: rule,
    duplicate,
    rules,
    verification,
  };
});

defineSafe('removeRule', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const rawIds = Array.isArray(payload.ruleIds)
    ? payload.ruleIds
    : typeof payload.ruleId === 'string'
      ? [payload.ruleId]
      : [];

  const ruleIds = rawIds
    .filter((id) => typeof id === 'string' && id.trim().length > 0)
    .map((id) => id.trim());

  if (ruleIds.length === 0) {
    throw new Error('No rule IDs were provided for removal.');
  }
  if (ruleIds.length > MAX_DELETE_BATCH) {
    throw new Error(`Cannot remove more than ${MAX_DELETE_BATCH} rules in a single request.`);
  }

  const { removedCount, rules, verification } = await removeRulesByIds(projectKey, ruleIds);
  return { projectKey, removedCount, rules, verification };
});

defineSafe('clearRules', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const { rules, verification } = await clearProjectRules(projectKey);
  return { projectKey, rules, verification };
});

defineSafe('seedDemo', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const { rules, verification } = await seedTelecomDemo(projectKey);
  return { projectKey, rules, verification };
});

defineSafe('simulateWhatIf', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const proposedExpression =
    typeof payload.proposedExpression === 'string' ? payload.proposedExpression : '';

  const simulation = await runWhatIfSimulation(projectKey, proposedExpression);
  return { projectKey, simulation };
});

defineSafe('scanDeadlocks', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const report = await runLiveDeadlockAnalysis(projectKey);
  return { projectKey, report };
});

defineSafe('scanDemoDeadlocks', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const report = runDemoDeadlockAnalysis();
  return { projectKey, report };
});

defineSafe('postProofComment', async ({ context, payload }) => {
  const projectKey = resolveProjectKey(context, payload);
  const issueKey = resolveTargetIssueKey(context, payload, projectKey);
  const result = await postVerificationComment(projectKey, issueKey, true);
  return result;
});

export const uiHandler = resolver.getDefinitions();
