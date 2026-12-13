import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Plus,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { ApiError, apiRequest, downloadProtectedFile } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface WorkspaceRow {
  id: string;
  clientId: string;
  financialYear: string;
  title: string;
  auditType: string;
  auditScope: string;
  targetDays: number;
  auditStatus: string;
  reviewStatus: string;
  completionStatus: string;
  totalTransactionsAnalyzed: number;
}

interface ProgressData {
  documentsReceived: number;
  documentsMissing: number;
  checklistCompletionPct: number;
  reconciliationJobsCount: number;
  totalFindings: number;
  reviewedFindings: number;
  pendingReviewFindings: number;
  reviewProgressPct: number;
  bottlenecks: string[];
  nextAction: string;
  acceleratedWorkflowNote: string;
}

interface ChecklistItem {
  itemKey: string;
  label: string;
  category: string;
  status: string;
}

interface FindingItem {
  id: string;
  category: string;
  riskLevel: string;
  status: string;
  title: string;
  explanation: string;
  confidence: number;
  amountImpact?: number;
  evidence: Array<{ sourceDocument: string; sourceReference?: string; detail: string }>;
  reviewerComment?: string;
}

interface WorkingPaperSummary {
  id: string;
  title: string;
  finalStatus: string;
  createdAt: string;
}

interface DraftReport {
  disclaimer: string;
  verifiedFacts: Array<{ id: string; title: string; riskLevel: string; status: string }>;
  aiObservations: Array<{ id: string; label: string; title: string; riskLevel: string; explanation: string }>;
  unresolvedIssues: Array<{ type: string; detail: string }>;
  pendingApprovals: {
    unreviewedFindingsCount: number;
    unapprovedWorkingPapersCount: number;
    caSignOffCompleted: boolean;
  };
}

interface ClientOption {
  id: string;
  businessName: string;
}

interface ExtractionOption {
  id: string;
  clientId: string;
  originalFileName: string;
  documentType: string;
  tabularRows: Array<Record<string, unknown>>;
}

export function AuditEnginePage() {
  const { membership, hasPermission } = useAuth();
  const isOwner = membership?.role === 'CA_OWNER';
  const canReview = hasPermission('audit.review');

  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [extractions, setExtractions] = useState<ExtractionOption[]>([]);
  const [selectedId, setSelectedId] = useState('');

  const [detail, setDetail] = useState<{
    workspace: WorkspaceRow;
    checklist: { items: ChecklistItem[] } | null;
    progress: ProgressData | null;
    workingPapers: WorkingPaperSummary[];
  } | null>(null);
  const [findings, setFindings] = useState<FindingItem[]>([]);
  const [draftReport, setDraftReport] = useState<DraftReport | null>(null);

  const [tab, setTab] = useState<'checklist' | 'findings' | 'reconcile' | 'report'>('checklist');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    clientId: '',
    title: '',
    auditType: 'STATUTORY_AUDIT',
    financialYear: '2025-26',
    auditScope: 'Full year books, bank statements, and GST compliance verification',
    targetDays: 2,
  });

  const [bankExtId, setBankExtId] = useState('');
  const [ledgerExtId, setLedgerExtId] = useState('');
  const [signOffNote, setSignOffNote] = useState('');

  const loadWorkspaces = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [wsRes, cRes, eRes] = await Promise.all([
        apiRequest<{ workspaces: WorkspaceRow[] }>('/api/v1/audit/workspaces'),
        apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100').catch(() => ({
          clients: [],
        })),
        apiRequest<{ extractions: ExtractionOption[] }>('/api/v1/extractions').catch(() => ({
          extractions: [],
        })),
      ]);
      setWorkspaces(wsRes.workspaces);
      setClients(cRes.clients);
      setExtractions(eRes.extractions.filter((e) => e.tabularRows && e.tabularRows.length > 0));
      if (cRes.clients.length > 0) {
        setCreateForm((p) => ({ ...p, clientId: p.clientId || cRes.clients[0].id }));
      }
      if (wsRes.workspaces.length > 0 && !selectedId) {
        setSelectedId(wsRes.workspaces[0].id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load audit workspaces');
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  const loadWorkspaceDetail = useCallback(async (wsId: string) => {
    if (!wsId) {
      setDetail(null);
      return;
    }
    try {
      const [dRes, fRes, rRes] = await Promise.all([
        apiRequest<{
          workspace: WorkspaceRow;
          checklist: { items: ChecklistItem[] } | null;
          progress: ProgressData | null;
          workingPapers: WorkingPaperSummary[];
        }>(`/api/v1/audit/workspaces/${wsId}`),
        apiRequest<{ findings: FindingItem[] }>(`/api/v1/audit/findings?workspaceId=${wsId}`),
        apiRequest<{ report: DraftReport }>(`/api/v1/audit/workspaces/${wsId}/draft-report`),
      ]);
      setDetail(dRes);
      setFindings(fRes.findings);
      setDraftReport(rRes.report);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load workspace details');
    }
  }, []);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  useEffect(() => {
    if (selectedId) {
      void loadWorkspaceDetail(selectedId);
    }
  }, [selectedId, loadWorkspaceDetail]);

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiRequest<{ workspace: WorkspaceRow }>('/api/v1/audit/workspaces', {
        method: 'POST',
        body: JSON.stringify(createForm),
      });
      setCreateOpen(false);
      setCreateForm((p) => ({ ...p, title: '' }));
      setSelectedId(res.workspace.id);
      setBanner('Audit workspace created with configurable document checklist.');
      await loadWorkspaces();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create workspace');
    }
  };

  const handleRequestChecklistDoc = async (itemKey: string) => {
    if (!detail) return;
    try {
      await apiRequest(`/api/v1/audit/workspaces/${detail.workspace.id}/checklist`, {
        method: 'PATCH',
        body: JSON.stringify({ itemKey, requestFromClient: true }),
      });
      setBanner(`Document request triggered for ${itemKey}.`);
      await loadWorkspaceDetail(detail.workspace.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to request document');
    }
  };

  const handleRunBankRecon = async () => {
    if (!detail || !bankExtId || !ledgerExtId) return;
    setError('');
    try {
      const res = await apiRequest<{ findingsCount: number }>(
        `/api/v1/audit/workspaces/${detail.workspace.id}/bank-reconciliation`,
        {
          method: 'POST',
          body: JSON.stringify({ bankExtractionId: bankExtId, ledgerExtractionId: ledgerExtId }),
        },
      );
      setBanner(`Bank reconciliation finished (${res.findingsCount} finding(s) flagged).`);
      await loadWorkspaceDetail(detail.workspace.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Bank reconciliation failed');
    }
  };

  const handleReviewFinding = async (
    findingId: string,
    status: 'CONFIRMED' | 'REJECTED' | 'RESOLVED' | 'ESCALATED',
  ) => {
    if (!detail) return;
    try {
      await apiRequest(`/api/v1/audit/findings/${findingId}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setBanner(`Finding marked ${status}.`);
      await loadWorkspaceDetail(detail.workspace.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Review failed');
    }
  };

  const handleGenerateWorkingPaper = async () => {
    if (!detail) return;
    try {
      await apiRequest(`/api/v1/audit/workspaces/${detail.workspace.id}/working-papers`, {
        method: 'POST',
      });
      setBanner('Draft working paper generated.');
      await loadWorkspaceDetail(detail.workspace.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to generate working paper');
    }
  };

  const handleCaSignOff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    try {
      await apiRequest(`/api/v1/audit/workspaces/${detail.workspace.id}/ca-signoff`, {
        method: 'POST',
        body: JSON.stringify({ caSignOffNote: signOffNote }),
      });
      setSignOffNote('');
      setBanner('CA Owner sign-off recorded.');
      await loadWorkspaceDetail(detail.workspace.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Sign-off failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            AI Audit Engine
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Accelerates audit preparation towards a 2-day workflow where scope and data quality permit. Qualified CA verification and sign-off remain mandatory.
          </p>
        </div>
        {canReview && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            New Audit Workspace
          </button>
        )}
      </div>

      {banner && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
          {banner}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : workspaces.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <Sparkles className="mx-auto h-10 w-10 text-indigo-500" />
          <p className="mt-2 text-sm text-slate-500">
            Create an Audit Workspace to auto-generate the checklist, run reconciliations, and review AI findings.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-wrap gap-2">
            {workspaces.map((ws) => (
              <button
                key={ws.id}
                type="button"
                onClick={() => setSelectedId(ws.id)}
                className={`rounded-xl border px-4 py-2 text-left text-xs transition ${
                  selectedId === ws.id
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200'
                    : 'border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                <div className="font-semibold">{ws.title}</div>
                <div className="opacity-75">
                  FY {ws.financialYear} · {ws.auditType}
                </div>
              </button>
            ))}
          </div>

          {detail && (
            <>
              {/* Progress & Bottleneck Tracker */}
              {detail.progress && (
                <div className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 md:grid-cols-4">
                  <div>
                    <div className="text-xs text-slate-500">Checklist Readiness</div>
                    <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">
                      {detail.progress.checklistCompletionPct}%
                    </div>
                    <div className="text-xs text-slate-400">
                      {detail.progress.documentsReceived} received · {detail.progress.documentsMissing} missing
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">Findings Reviewed</div>
                    <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">
                      {detail.progress.reviewProgressPct}%
                    </div>
                    <div className="text-xs text-slate-400">
                      {detail.progress.pendingReviewFindings} pending CA review
                    </div>
                  </div>
                  <div className="md:col-span-2">
                    <div className="text-xs font-semibold uppercase text-indigo-600 dark:text-indigo-400">
                      Next Action (2-Day Prep Workflow)
                    </div>
                    <div className="mt-1 text-sm font-medium text-slate-900 dark:text-white">
                      {detail.progress.nextAction}
                    </div>
                    {detail.progress.bottlenecks.length > 0 && (
                      <div className="mt-1 text-xs text-amber-600 dark:text-amber-400">
                        Bottleneck: {detail.progress.bottlenecks[0]}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Tabs */}
              <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800">
                {(
                  [
                    ['checklist', 'Document Checklist'],
                    ['reconcile', 'Bank Reconciliation'],
                    ['findings', `AI Findings (${findings.length})`],
                    ['report', 'Working Papers & Draft Report'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setTab(key)}
                    className={`border-b-2 px-4 py-2 text-sm font-medium ${
                      tab === key
                        ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                        : 'border-transparent text-slate-500'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab === 'checklist' && detail.checklist && (
                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
                  {detail.checklist.items.map((item) => (
                    <div key={item.itemKey} className="flex items-center justify-between px-4 py-3 text-sm">
                      <div className="flex items-center gap-2">
                        <ClipboardCheck className="h-4 w-4 text-slate-400" />
                        <span className="font-medium text-slate-900 dark:text-white">
                          {item.label}
                        </span>
                        <StatusBadge status={item.status} />
                      </div>
                      {canReview && item.status === 'MISSING' && (
                        <button
                          type="button"
                          onClick={() => void handleRequestChecklistDoc(item.itemKey)}
                          className="rounded-lg border border-indigo-200 px-3 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:border-indigo-900 dark:text-indigo-300"
                        >
                          Request from Client
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {tab === 'reconcile' && (
                <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Automated Bank vs Ledger Reconciliation
                  </h2>
                  <p className="text-xs text-slate-500">
                    Select two extracted tabular CSV/XLSX documents for this client to match transactions, detect duplicates, and flag discrepancies. Uncertain matches always require CA approval.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <select
                      value={bankExtId}
                      onChange={(e) => setBankExtId(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      <option value="">Select Bank Statement Extraction</option>
                      {extractions
                        .filter((e) => e.clientId === detail.workspace.clientId)
                        .map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.originalFileName} ({e.tabularRows.length} rows)
                          </option>
                        ))}
                    </select>
                    <select
                      value={ledgerExtId}
                      onChange={(e) => setLedgerExtId(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      <option value="">Select Ledger Extraction</option>
                      {extractions
                        .filter((e) => e.clientId === detail.workspace.clientId)
                        .map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.originalFileName} ({e.tabularRows.length} rows)
                          </option>
                        ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={!bankExtId || !ledgerExtId || !canReview}
                    onClick={() => void handleRunBankRecon()}
                    className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    Run Reconciliation
                  </button>
                </div>
              )}

              {tab === 'findings' && (
                <div className="space-y-3">
                  {findings.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-900">
                      No findings recorded yet.
                    </div>
                  ) : (
                    findings.map((f) => (
                      <div
                        key={f.id}
                        className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <AlertTriangle className="h-4 w-4 text-amber-500" />
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {f.title}
                            </span>
                            <StatusBadge status={f.riskLevel} />
                            <StatusBadge status={f.status} />
                          </div>
                          <span className="text-xs text-slate-400">
                            Conf {Math.round(f.confidence * 100)}%
                          </span>
                        </div>
                        <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                          {f.explanation}
                        </p>
                        {f.evidence.length > 0 && (
                          <div className="mt-2 rounded bg-slate-50 p-2 text-[11px] text-slate-500 dark:bg-slate-800">
                            Evidence: {f.evidence[0].sourceDocument}{' '}
                            {f.evidence[0].sourceReference ? `(${f.evidence[0].sourceReference})` : ''} —{' '}
                            {f.evidence[0].detail}
                          </div>
                        )}
                        {canReview && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void handleReviewFinding(f.id, 'CONFIRMED')}
                              className="rounded border border-emerald-200 px-2.5 py-1 text-xs text-emerald-700 dark:border-emerald-900 dark:text-emerald-300"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleReviewFinding(f.id, 'REJECTED')}
                              className="rounded border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700"
                            >
                              Reject False Positive
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleReviewFinding(f.id, 'RESOLVED')}
                              className="rounded border border-indigo-200 px-2.5 py-1 text-xs text-indigo-700 dark:border-indigo-900 dark:text-indigo-300"
                            >
                              Resolve
                            </button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {tab === 'report' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <div>
                      <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                        Audit Working Papers
                      </h2>
                      <p className="text-xs text-slate-500">
                        Export evidence-backed working papers to Excel or PDF.
                      </p>
                    </div>
                    {canReview && (
                      <button
                        type="button"
                        onClick={() => void handleGenerateWorkingPaper()}
                        className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white"
                      >
                        <FileSpreadsheet className="h-4 w-4" />
                        Generate Draft Working Paper
                      </button>
                    )}
                  </div>

                  {detail.workingPapers.map((wp) => (
                    <div
                      key={wp.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div>
                        <div className="font-medium text-slate-900 dark:text-white">{wp.title}</div>
                        <StatusBadge status={wp.finalStatus} />
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void downloadProtectedFile(
                              `/api/v1/audit/working-papers/${wp.id}/export?format=xlsx`,
                              `working-paper-${wp.id}.xlsx`,
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-slate-700"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Excel
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void downloadProtectedFile(
                              `/api/v1/audit/working-papers/${wp.id}/export?format=pdf`,
                              `working-paper-${wp.id}.pdf`,
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs dark:border-slate-700"
                        >
                          <Download className="h-3.5 w-3.5" />
                          PDF
                        </button>
                      </div>
                    </div>
                  ))}

                  {draftReport && (
                    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 text-xs dark:border-slate-800 dark:bg-slate-900">
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                        {draftReport.disclaimer}
                      </div>
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                          <div className="font-semibold">Verified Facts</div>
                          <div className="mt-1 text-lg font-bold">
                            {draftReport.verifiedFacts.length}
                          </div>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                          <div className="font-semibold">AI Observations (Unreviewed)</div>
                          <div className="mt-1 text-lg font-bold">
                            {draftReport.aiObservations.length}
                          </div>
                        </div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                          <div className="font-semibold">Unresolved Issues</div>
                          <div className="mt-1 text-lg font-bold">
                            {draftReport.unresolvedIssues.length}
                          </div>
                        </div>
                      </div>

                      {isOwner && detail.workspace.completionStatus !== 'SIGNED_OFF_BY_CA' && (
                        <form onSubmit={handleCaSignOff} className="mt-4 flex flex-wrap gap-2 border-t border-slate-200 pt-4 dark:border-slate-800">
                          <input
                            type="text"
                            required
                            value={signOffNote}
                            onChange={(e) => setSignOffNote(e.target.value)}
                            placeholder="CA Owner professional conclusion & sign-off note..."
                            className="min-w-[260px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                          />
                          <button
                            type="submit"
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white"
                          >
                            <ShieldCheck className="h-4 w-4" />
                            CA Owner Sign-Off
                          </button>
                        </form>
                      )}
                      {detail.workspace.completionStatus === 'SIGNED_OFF_BY_CA' && (
                        <div className="inline-flex items-center gap-1.5 font-semibold text-emerald-600">
                          <CheckCircle2 className="h-4 w-4" />
                          Explicitly Signed Off by Qualified CA Owner
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreateWorkspace}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Create Audit Workspace
            </h2>
            <div className="mt-4 space-y-3">
              <select
                required
                value={createForm.clientId}
                onChange={(e) => setCreateForm({ ...createForm, clientId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.businessName}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                placeholder="Audit Workspace Title"
                value={createForm.title}
                onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={createForm.auditType}
                  onChange={(e) => setCreateForm({ ...createForm, auditType: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  <option value="STATUTORY_AUDIT">STATUTORY_AUDIT</option>
                  <option value="TAX_AUDIT">TAX_AUDIT</option>
                  <option value="GST_AUDIT">GST_AUDIT</option>
                  <option value="INTERNAL_AUDIT">INTERNAL_AUDIT</option>
                </select>
                <input
                  type="text"
                  value={createForm.financialYear}
                  onChange={(e) => setCreateForm({ ...createForm, financialYear: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <textarea
                rows={2}
                required
                value={createForm.auditScope}
                onChange={(e) => setCreateForm({ ...createForm, auditScope: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
              >
                Create Workspace
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
