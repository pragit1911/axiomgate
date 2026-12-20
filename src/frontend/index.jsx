import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  Code,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Strong,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

function readFieldValue(eventOrValue) {
  if (typeof eventOrValue === 'string') return eventOrValue;
  return eventOrValue?.target?.value ?? '';
}

function formatBooleanWitness(model) {
  if (!model || typeof model !== 'object') return '';
  return Object.keys(model)
    .sort()
    .map((key) => `${key}=${model[key] ? 'TRUE' : 'FALSE'}`)
    .join(', ');
}

function formatNumericSchedule(values) {
  if (!values || typeof values !== 'object') return '';
  return Object.keys(values)
    .sort()
    .map((key) => `${key}=${values[key]}`)
    .join(', ');
}

async function callResolver(name, payload = {}) {
  const res = await invoke(name, payload);
  if (!res || res.ok === false) {
    throw new Error(res?.error || `Action "${name}" failed.`);
  }
  return res;
}

const App = () => {
  const context = useProductContext();
  const contextReady = context !== undefined;
  const ext = context?.extension ?? {};
  const projectKey = ext?.project?.key || 'DEMO';
  const liveIssueKey = ext?.issue?.key || '';
  const defaultSourceKey = liveIssueKey || `${projectKey}-101`;

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const [rules, setRules] = useState([]);
  const [verification, setVerification] = useState(null);

  const [sourceInput, setSourceInput] = useState(defaultSourceKey);
  const [exprInput, setExprInput] = useState('');
  const [auditIssueInput, setAuditIssueInput] = useState(liveIssueKey);

  const [simInput, setSimInput] = useState('REQUIRE PROD_RELEASE => !DEEP_PACKET_INSPECTION');
  const [simResult, setSimResult] = useState(null);

  const [deadlocks, setDeadlocks] = useState(null);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    setSourceInput(defaultSourceKey);
  }, [defaultSourceKey]);

  useEffect(() => {
    if (liveIssueKey) {
      setAuditIssueInput(liveIssueKey);
    }
  }, [liveIssueKey]);

  const loadState = async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    setConfirmClear(false);
    try {
      const res = await callResolver('getProjectState', { projectKey });
      if (seq !== loadSeqRef.current) return;
      setRules(res.rules || []);
      setVerification(res.verification || null);
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!contextReady) return;
    loadState();
  }, [contextReady, projectKey]);

  const handleSeedDemo = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    setConfirmClear(false);
    try {
      const res = await callResolver('seedDemo', { projectKey });
      setRules(res.rules || []);
      setVerification(res.verification || null);
      setSimResult(null);
      setNotice(
        `Loaded 14-invariant Telecom & Security Outage scenario into ${res.projectKey}.`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleClearAll = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setConfirmClear(false);
    try {
      const res = await callResolver('clearRules', { projectKey });
      setRules(res.rules || []);
      setVerification(res.verification || null);
      setSimResult(null);
      setNotice(`Cleared all stored invariants for project ${res.projectKey}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAddRule = async () => {
    if (!exprInput.trim()) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setConfirmClear(false);
    try {
      const res = await callResolver('addRule', {
        projectKey,
        sourceKey: sourceInput || defaultSourceKey,
        expression: exprInput,
      });
      setRules(res.rules || []);
      setVerification(res.verification || null);
      setExprInput('');
      setNotice(
        res.duplicate
          ? `Invariant already exists for ${res.added.sourceKey}; re-verified workspace.`
          : `Added ${res.added.kind} invariant for ${res.added.sourceKey}.`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveRules = async (ruleIds, label) => {
    if (!Array.isArray(ruleIds) || ruleIds.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setConfirmClear(false);
    try {
      const res = await callResolver('removeRule', { projectKey, ruleIds });
      setRules(res.rules || []);
      setVerification(res.verification || null);
      setNotice(
        label
          ? `Applied repair (${label}) and re-verified workspace.`
          : `Removed ${res.removedCount} invariant(s) and re-verified workspace.`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSimulate = async (overrideExpression) => {
    const targetExpr = typeof overrideExpression === 'string' ? overrideExpression : simInput;
    if (!targetExpr.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await callResolver('simulateWhatIf', {
        projectKey,
        proposedExpression: targetExpr,
      });
      setSimResult(res.simulation || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleScanDeadlocks = async (demo) => {
    setBusy(true);
    setError(null);
    try {
      const res = await callResolver(demo ? 'scanDemoDeadlocks' : 'scanDeadlocks', {
        projectKey,
      });
      setDeadlocks(res.report || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handlePostComment = async (explicitIssueKey) => {
    const targetIssue = (explicitIssueKey || auditIssueInput || liveIssueKey).trim();
    if (!targetIssue) {
      setError(`Enter a Jira issue key (for example, ${projectKey}-1) to post the proof comment.`);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await callResolver('postProofComment', {
        projectKey,
        issueKey: targetIssue,
      });
      setNotice(
        `Published formal proof audit to ${res.issueKey} (${res.overallStatus}, ${res.totalRules} invariants).`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!contextReady || loading) {
    return (
      <Stack space="space.200" alignInline="center">
        <Spinner size="large" />
        <Text>Running AxiomGate formal verification solvers...</Text>
      </Stack>
    );
  }

  const boolRep = verification?.booleanReport;
  const quantRep = verification?.quantitativeReport;
  const strippedCount =
    boolRep && boolRep.status === 'UNSAT'
      ? Math.max(0, boolRep.ruleCount - boolRep.minimalUnsatCore.length)
      : 0;
  const witnessText = formatBooleanWitness(boolRep?.witnessModel);
  const scheduleText = formatNumericSchedule(quantRep?.variableValues);

  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="center" shouldWrap>
        <Stack space="space.050">
          <Heading as="h2">AxiomGate Formal Verification Engine</Heading>
          <Text>
            Project <Strong>{projectKey}</Strong> — CDCL SAT, Bellman-Ford Difference Logic &amp; Tarjan SCC Deadlock Prover
          </Text>
        </Stack>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {verification && (
            <Lozenge
              appearance={verification.overallStatus === 'VERIFIED' ? 'success' : 'removed'}
              isBold
            >
              {verification.overallStatus === 'VERIFIED' ? 'FORMALLY VERIFIED' : 'CONFLICT PROVEN'}
            </Lozenge>
          )}
          <Button appearance="primary" onClick={handleSeedDemo} isDisabled={busy}>
            Load Telecom Outage Demo
          </Button>
          {liveIssueKey && (
            <Button
              appearance="default"
              onClick={() => handlePostComment(liveIssueKey)}
              isDisabled={busy}
            >
              Post Proof to {liveIssueKey}
            </Button>
          )}
          <Button appearance="subtle" onClick={loadState} isDisabled={busy}>
            Re-Verify
          </Button>
          {rules.length > 0 && (
            <Button
              appearance={confirmClear ? 'danger' : 'subtle'}
              onClick={handleClearAll}
              isDisabled={busy}
            >
              {confirmClear ? 'Confirm Clear All' : 'Clear All'}
            </Button>
          )}
        </Inline>
      </Inline>

      {error && (
        <SectionMessage appearance="error" title="Solver / Validation Error">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      {notice && (
        <SectionMessage appearance="success" title="AxiomGate Update">
          <Text>{notice}</Text>
        </SectionMessage>
      )}

      {boolRep && quantRep && (
        <Inline space="space.150" alignBlock="center" shouldWrap>
          <Lozenge appearance={boolRep.status === 'SAT' ? 'success' : 'removed'}>
            Boolean CDCL: {boolRep.status} ({boolRep.metrics.solveTimeMs}ms)
          </Lozenge>
          <Lozenge appearance={quantRep.status === 'FEASIBLE' ? 'success' : 'removed'}>
            Latency &amp; Budgets: {quantRep.status} ({quantRep.metrics.solveTimeMs}ms)
          </Lozenge>
          <Badge appearance="primary">{rules.length}</Badge>
          <Text>
            Invariants | Clauses: {boolRep.clauseCount} | Propagations: {boolRep.metrics.propagations} | Learned: {boolRep.metrics.learnedClauses}
          </Text>
        </Inline>
      )}

      <Tabs id="axiomgate-tabs">
        <TabList>
          <Tab>Boolean SAT &amp; Repairs</Tab>
          <Tab>Latency &amp; SLA Proofs</Tab>
          <Tab>Deadlock Graph</Tab>
          <Tab>What-If Simulator</Tab>
          <Tab>Invariant Registry ({rules.length})</Tab>
        </TabList>

        <TabPanel>
          <Box paddingBlockStart="space.200">
            <Stack space="space.200">
              {boolRep?.status === 'UNSAT' ? (
                <>
                  <SectionMessage
                    appearance="error"
                    title={`Minimal Unsatisfiable Core (MUS): ${boolRep.minimalUnsatCore.length} Irreducible Conflicting Tickets`}
                  >
                    <Stack space="space.100">
                      <Text>
                        The CDCL solver proved no configuration satisfies these tickets simultaneously. QuickXplain stripped {strippedCount} unrelated rule(s) in {boolRep.metrics.musQueries} solver queries:
                      </Text>
                      {boolRep.minimalUnsatCore.map((item) => (
                        <Inline key={item.ruleId} space="space.100" alignBlock="center" shouldWrap>
                          <Lozenge appearance="removed">{item.sourceKey}</Lozenge>
                          <Code>{item.expression}</Code>
                        </Inline>
                      ))}
                    </Stack>
                  </SectionMessage>

                  <Heading as="h3">Proven Minimal Repairs (MCS)</Heading>
                  <Stack space="space.150">
                    {boolRep.minimalRepairs.map((repair, idx) => {
                      const repairWitness = formatBooleanWitness(repair.witnessModel);
                      return (
                        <SectionMessage
                          key={repair.removedRuleIds.join('|') || idx}
                          appearance="discovery"
                          title={`Repair Option #${idx + 1}: Relax ${repair.removedSourceKeys.join(', ')}`}
                        >
                          <Stack space="space.100">
                            <Text>
                              Removing <Code>{repair.removedExpressions.join(' ; ')}</Code> restores Boolean consistency.
                            </Text>
                            {repairWitness && (
                              <Text>
                                <Strong>Verified SAT Witness:</Strong> {repairWitness}
                              </Text>
                            )}
                            <Box>
                              <Button
                                appearance="primary"
                                isDisabled={busy}
                                onClick={() =>
                                  handleRemoveRules(
                                    repair.removedRuleIds,
                                    `Relax ${repair.removedSourceKeys.join(', ')}`
                                  )
                                }
                              >
                                Apply Repair &amp; Re-Verify
                              </Button>
                            </Box>
                          </Stack>
                        </SectionMessage>
                      );
                    })}
                  </Stack>
                </>
              ) : (
                <SectionMessage appearance="success" title="Boolean Invariants Satisfiable (SAT)">
                  <Stack space="space.100">
                    <Text>
                      All {boolRep?.ruleCount ?? 0} active Boolean and cardinality invariants are globally consistent (independent witness check passed).
                    </Text>
                    {witnessText && (
                      <Text>
                        <Strong>Verified Configuration Witness:</Strong> {witnessText}
                      </Text>
                    )}
                  </Stack>
                </SectionMessage>
              )}
            </Stack>
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlockStart="space.200">
            <Stack space="space.200">
              {quantRep?.negativeCycleProof && quantRep.negativeCycleProof.length > 0 ? (
                <SectionMessage
                  appearance="error"
                  title={`Bellman-Ford Negative Cycle Proof (Algebraic Sum = ${quantRep.cycleWeightSum})`}
                >
                  <Stack space="space.100">
                    <Text>
                      Chained timing/difference inequalities form an impossible elementary cycle whose edge weights sum below zero:
                    </Text>
                    {quantRep.negativeCycleProof.map((edge, idx) => (
                      <Inline
                        key={`${edge.ruleId}_${idx}`}
                        space="space.100"
                        alignBlock="center"
                        shouldWrap
                      >
                        <Lozenge appearance="removed">{edge.sourceKey}</Lozenge>
                        <Code>{edge.expression}</Code>
                        <Text>
                          ({edge.from} -&gt; {edge.to}, weight {edge.weight})
                        </Text>
                        <Button
                          appearance="subtle"
                          isDisabled={busy}
                          onClick={() =>
                            handleRemoveRules([edge.ruleId], `Remove ${edge.sourceKey}`)
                          }
                        >
                          Remove Edge
                        </Button>
                      </Inline>
                    ))}
                  </Stack>
                </SectionMessage>
              ) : (
                <SectionMessage appearance="success" title="Difference Timing Constraints Feasible">
                  <Stack space="space.100">
                    <Text>
                      No negative timing cycles detected across {quantRep?.metrics?.differenceConstraintCount ?? 0} difference constraints.
                    </Text>
                    {scheduleText && (
                      <Text>
                        <Strong>Feasible Normalized Timeline:</Strong> {scheduleText}
                      </Text>
                    )}
                  </Stack>
                </SectionMessage>
              )}

              {quantRep?.budgetViolations && quantRep.budgetViolations.length > 0 ? (
                quantRep.budgetViolations.map((bv, idx) => (
                  <SectionMessage
                    key={`${bv.pool}_${bv.capRuleId || idx}`}
                    appearance="warning"
                    title={`Resource Budget Exceeded: ${bv.pool} (+${bv.excess} over limit ${bv.limit})`}
                  >
                    <Stack space="space.100">
                      <Text>
                        Cap owned by <Strong>{bv.capSourceKey}</Strong> ({bv.limit}), but component floors sum to{' '}
                        <Strong>{bv.totalAllocated}</Strong>:
                      </Text>
                      {bv.allocations.map((a, i) => (
                        <Inline
                          key={`${a.ruleId || i}`}
                          space="space.100"
                          alignBlock="center"
                          shouldWrap
                        >
                          <Lozenge appearance="moved">{a.sourceKey}</Lozenge>
                          <Code>{a.expression}</Code>
                          <Button
                            appearance="subtle"
                            isDisabled={busy}
                            onClick={() =>
                              handleRemoveRules([a.ruleId], `Remove ${a.sourceKey}`)
                            }
                          >
                            Remove Alloc
                          </Button>
                        </Inline>
                      ))}
                    </Stack>
                  </SectionMessage>
                ))
              ) : (
                <SectionMessage appearance="success" title="All Resource Budgets Within Cap">
                  <Text>Every active BUDGET pool satisfies all downstream ALLOC component floors.</Text>
                </SectionMessage>
              )}

              {quantRep?.poolSummaries && quantRep.poolSummaries.length > 0 && (
                <DynamicTable
                  caption="SLA Resource Pool Summary"
                  head={{
                    cells: [
                      { key: 'pool', content: 'Resource Pool' },
                      { key: 'cap', content: 'Budget Cap' },
                      { key: 'alloc', content: 'Total Allocated' },
                      { key: 'headroom', content: 'Headroom' },
                      { key: 'status', content: 'Status' },
                    ],
                  }}
                  rows={quantRep.poolSummaries.map((p) => ({
                    key: p.pool,
                    cells: [
                      { key: 'pool', content: <Strong>{p.pool}</Strong> },
                      { key: 'cap', content: p.limit === null ? 'Uncapped' : String(p.limit) },
                      { key: 'alloc', content: String(p.totalAllocated) },
                      { key: 'headroom', content: p.headroom === null ? 'N/A' : String(p.headroom) },
                      {
                        key: 'status',
                        content: (
                          <Lozenge
                            appearance={
                              p.status === 'EXCEEDED'
                                ? 'removed'
                                : p.status === 'WITHIN_CAP'
                                  ? 'success'
                                  : 'default'
                            }
                          >
                            {p.status}
                          </Lozenge>
                        ),
                      },
                    ],
                  }))}
                />
              )}
            </Stack>
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlockStart="space.200">
            <Stack space="space.200">
              <Inline space="space.100" shouldWrap>
                <Button
                  appearance="primary"
                  isDisabled={busy}
                  onClick={() => handleScanDeadlocks(false)}
                >
                  Scan Live Jira Links ({projectKey})
                </Button>
                <Button
                  appearance="default"
                  isDisabled={busy}
                  onClick={() => handleScanDeadlocks(true)}
                >
                  Run Demo Telecom Deadlock Graph
                </Button>
              </Inline>

              {!deadlocks ? (
                <EmptyState
                  header="Tarjan Strongly Connected Components Analyzer"
                  description="Scan live Jira 'blocks' links or run the telecom demo graph to prove circular release deadlocks, minimal cut edges, and transitive blast radius."
                />
              ) : (
                <Stack space="space.200">
                  {deadlocks.deadlockCycles.length > 0 ? (
                    <>
                      <SectionMessage
                        appearance="error"
                        title={`${deadlocks.deadlockCycles.length} Circular Release Deadlock(s) Detected (${deadlocks.metrics?.solveTimeMs ?? 0}ms)`}
                      >
                        <Stack space="space.100">
                          <Text>
                            Verified directed blocker loops across {deadlocks.totalIssues} issues and {deadlocks.totalEdges} edges:
                          </Text>
                          {deadlocks.deadlockCycles.map((cycle, idx) => (
                            <Code key={idx}>{`${cycle.join(' -> ')} -> ${cycle[0]}`}</Code>
                          ))}
                        </Stack>
                      </SectionMessage>

                      {deadlocks.recommendedBreaks && deadlocks.recommendedBreaks.length > 0 && (
                        <SectionMessage
                          appearance="discovery"
                          title={`Recommended Minimal Deadlock Break (${deadlocks.recommendedBreaks.length} link${deadlocks.recommendedBreaks.length > 1 ? 's' : ''})`}
                        >
                          <Stack space="space.100">
                            {deadlocks.recommendedBreaks.map((brk, idx) => (
                              <Inline key={idx} space="space.100" alignBlock="center" shouldWrap>
                                <Code>{`${brk.from} --[${brk.relation}]--> ${brk.to}`}</Code>
                                <Text>{brk.reason}</Text>
                              </Inline>
                            ))}
                          </Stack>
                        </SectionMessage>
                      )}
                    </>
                  ) : (
                    <SectionMessage appearance="success" title="Dependency Graph Acyclic">
                      <Text>
                        Scanned {deadlocks.totalIssues} issues and {deadlocks.totalEdges} blocker edges in {deadlocks.metrics?.solveTimeMs ?? 0}ms with zero circular deadlocks.
                      </Text>
                    </SectionMessage>
                  )}

                  {deadlocks.blastRadiusRanking.length > 0 && (
                    <DynamicTable
                      caption="Transitive Blast Radius Ranking"
                      head={{
                        cells: [
                          { key: 'issue', content: 'Issue Key' },
                          { key: 'deadlock', content: 'SCC Status' },
                          { key: 'direct', content: 'Direct Blocks' },
                          { key: 'transitive', content: 'Transitive Blast Radius' },
                        ],
                      }}
                      rows={deadlocks.blastRadiusRanking.map((row) => ({
                        key: row.issueKey,
                        cells: [
                          { key: 'issue', content: <Strong>{row.issueKey}</Strong> },
                          {
                            key: 'deadlock',
                            content: (
                              <Lozenge appearance={row.inDeadlock ? 'removed' : 'success'}>
                                {row.inDeadlock ? 'DEADLOCK' : 'ACYCLIC'}
                              </Lozenge>
                            ),
                          },
                          { key: 'direct', content: String(row.directBlocksCount) },
                          { key: 'transitive', content: String(row.transitiveBlockedCount) },
                        ],
                      }))}
                    />
                  )}
                </Stack>
              )}
            </Stack>
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlockStart="space.200">
            <Stack space="space.200">
              <Text>
                Dry-run a candidate invariant against active project rules without saving—powered by the exact same engine exposed over <Code>rovo:mcp</Code>.
              </Text>
              <Textfield
                name="simExpression"
                value={simInput}
                isDisabled={busy}
                onChange={(e) => setSimInput(readFieldValue(e))}
                placeholder="e.g. REQUIRE PROD_RELEASE => LEGACY_TLS or ALLOC(edge_p99_ms >= 5)"
              />
              <Inline space="space.100" shouldWrap>
                <Button
                  appearance="primary"
                  isDisabled={busy}
                  onClick={() => handleSimulate()}
                >
                  Simulate Candidate Invariant
                </Button>
                <Button
                  appearance="subtle"
                  isDisabled={busy}
                  onClick={() => {
                    const expr = 'REQUIRE PROD_RELEASE => !ZERO_TRUST_MTLS';
                    setSimInput(expr);
                    handleSimulate(expr);
                  }}
                >
                  Test Conflict Preset
                </Button>
                <Button
                  appearance="subtle"
                  isDisabled={busy}
                  onClick={() => {
                    const expr = 'REQUIRE CERT_ROTATION_24H => HSM_BACKED_KEYS';
                    setSimInput(expr);
                    handleSimulate(expr);
                  }}
                >
                  Test Safe Preset
                </Button>
              </Inline>

              {simResult && (
                <SectionMessage
                  appearance={simResult.overallStatus === 'VERIFIED' ? 'success' : 'error'}
                  title={`Dry-Run Simulation Verdict: ${simResult.overallStatus}`}
                >
                  <Stack space="space.100">
                    <Text>
                      Boolean CDCL: <Strong>{simResult.booleanReport.status}</Strong> | Quantitative:{' '}
                      <Strong>{simResult.quantitativeReport.status}</Strong>
                    </Text>
                    {simResult.booleanReport.minimalUnsatCore.length > 0 && (
                      <Text>
                        Conflicting MUS Tickets:{' '}
                        {simResult.booleanReport.minimalUnsatCore
                          .map((c) => c.sourceKey)
                          .join(', ')}
                      </Text>
                    )}
                    {simResult.quantitativeReport.negativeCycleProof.length > 0 && (
                      <Text>
                        Timing Cycle Sum: {simResult.quantitativeReport.cycleWeightSum} (
                        {simResult.quantitativeReport.negativeCycleProof
                          .map((e) => e.sourceKey)
                          .join(' -> ')}
                        )
                      </Text>
                    )}
                    {simResult.quantitativeReport.budgetViolations.length > 0 && (
                      <Text>
                        Budget Overruns:{' '}
                        {simResult.quantitativeReport.budgetViolations
                          .map((b) => `${b.pool} (+${b.excess})`)
                          .join(', ')}
                      </Text>
                    )}
                  </Stack>
                </SectionMessage>
              )}
            </Stack>
          </Box>
        </TabPanel>

        <TabPanel>
          <Box paddingBlockStart="space.200">
            <Stack space="space.250">
              <Stack space="space.100">
                <Heading as="h3">Register New Formal Invariant</Heading>
                <Text>
                  Supported DSL: <Code>REQUIRE A =&gt; (B &amp; C)</Code> | <Code>MUTEX(A, B)</Code> |{' '}
                  <Code>EXACTLY_ONE(A, B, C)</Code> | <Code>AT_MOST_K(2, A, B, C)</Code> |{' '}
                  <Code>DIFF(a - b &lt;= 5)</Code> | <Code>BUDGET(ms &lt;= 15)</Code> |{' '}
                  <Code>ALLOC(ms &gt;= 6)</Code>
                </Text>
                <Inline space="space.100" shouldWrap>
                  <Textfield
                    name="sourceKey"
                    value={sourceInput}
                    isDisabled={busy}
                    onChange={(e) => setSourceInput(readFieldValue(e))}
                    placeholder={`${projectKey}-101`}
                  />
                  <Textfield
                    name="expression"
                    value={exprInput}
                    isDisabled={busy}
                    onChange={(e) => setExprInput(readFieldValue(e))}
                    placeholder="REQUIRE PROD_RELEASE => FIPS_TLS13"
                  />
                  <Button appearance="primary" isDisabled={busy} onClick={handleAddRule}>
                    Add Invariant
                  </Button>
                </Inline>
              </Stack>

              <Stack space="space.100">
                <Heading as="h3">Publish Audit Proof to Jira Issue</Heading>
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Textfield
                    name="auditIssueKey"
                    value={auditIssueInput}
                    isDisabled={busy}
                    onChange={(e) => setAuditIssueInput(readFieldValue(e))}
                    placeholder={`${projectKey}-1`}
                  />
                  <Button
                    appearance="default"
                    isDisabled={busy}
                    onClick={() => handlePostComment()}
                  >
                    Post Formal Proof Comment
                  </Button>
                </Inline>
              </Stack>

              {rules.length === 0 ? (
                <EmptyState
                  header="No Formal Invariants Registered Yet"
                  description="Click 'Load Telecom Outage Demo' above or add your first Boolean, cardinality, DIFF, BUDGET, or ALLOC rule."
                />
              ) : (
                <DynamicTable
                  rowsPerPage={15}
                  head={{
                    cells: [
                      { key: 'source', content: 'Source Ticket' },
                      { key: 'kind', content: 'Solver Domain' },
                      { key: 'expr', content: 'Formal Expression' },
                      { key: 'action', content: 'Action' },
                    ],
                  }}
                  rows={rules.map((r) => ({
                    key: r.id,
                    cells: [
                      { key: 'source', content: <Lozenge>{r.sourceKey}</Lozenge> },
                      { key: 'kind', content: r.kind },
                      { key: 'expr', content: <Code>{r.expression}</Code> },
                      {
                        key: 'action',
                        content: (
                          <Button
                            appearance="subtle"
                            isDisabled={busy}
                            onClick={() => handleRemoveRules([r.id])}
                          >
                            Remove
                          </Button>
                        ),
                      },
                    ],
                  }))}
                />
              )}
            </Stack>
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);