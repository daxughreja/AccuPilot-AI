import React, { useCallback, useEffect, useState } from 'react';
import { Check, Download, GitCompare, Plus, Upload } from 'lucide-react';
import { ApiError, apiRequest, downloadProtectedFile } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface ReconJob {
  id: string;
  clientId: string;
  status: string;
  summary: {
    totalLeftEntries: number;
    totalRightEntries: number;
    exactMatched: number;
    suggestedMatches: number;
    unmatchedLeft: number;
    unmatchedRight: number;
    duplicateCandidates: number;
  };
  createdAt: string;
}

interface ReconResultItem {
  id: string;
  matchStatus: string;
  leftEntry?: { date?: string; amount?: number; narration?: string };
  rightEntry?: { date?: string; amount?: number; narration?: string };
  amountDifference: number;
  dateDifferenceDays: number;
  confidence: number;
  explanation: string;
}

interface ClientOption {
  id: string;
  businessName: string;
}

export function BankReconciliationPage() {
  const { membership, hasPermission } = useAuth();
  const isOwner = membership?.role === 'CA_OWNER';
  const canEdit = hasPermission('audit.review') || hasPermission('documents.upload');

  const [jobs, setJobs] = useState<ReconJob[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [selectedJob, setSelectedJob] = useState<ReconJob | null>(null);
  const [results, setResults] = useState<ReconResultItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [runOpen, setRunOpen] = useState(false);
  const [clientId, setClientId] = useState('');
  const [bankFile, setBankFile] = useState<File | null>(null);
  const [ledgerFile, setLedgerFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  const loadJobs = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [jRes, cRes] = await Promise.all([
        apiRequest<{ jobs: ReconJob[] }>('/api/v1/bank-reconciliation/jobs'),
        apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100').catch(() => ({
          clients: [],
        })),
      ]);
      setJobs(jRes.jobs);
      setClients(cRes.clients);
      if (cRes.clients.length > 0 && !clientId) {
        setClientId(cRes.clients[0].id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load reconciliation jobs');
    } finally {
      setLoading(false);
    }
  }, [clientId]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const loadJobDetail = async (jobId: string) => {
    try {
      const res = await apiRequest<{ job: ReconJob; results: ReconResultItem[] }>(
        `/api/v1/bank-reconciliation/jobs/${jobId}`,
      );
      setSelectedJob(res.job);
      setResults(res.results);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load reconciliation details');
    }
  };

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bankFile || !ledgerFile) {
      setError('Attach both a Bank Statement CSV/XLSX and a Ledger CSV/XLSX.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('clientId', clientId);
      fd.append('bankFile', bankFile);
      fd.append('ledgerFile', ledgerFile);

      const res = await apiRequest<{ job: ReconJob }>('/api/v1/bank-reconciliation/run', {
        method: 'POST',
        body: fd,
      });
      setRunOpen(false);
      setBankFile(null);
      setLedgerFile(null);
      setBanner('Bank reconciliation completed. Original files preserved.');
      await loadJobs();
      await loadJobDetail(res.job.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Reconciliation run failed');
    } finally {
      setSaving(false);
    }
  };

  const handleResolve = async (resultId: string, matchStatus: 'APPROVED' | 'MISMATCH') => {
    try {
      await apiRequest(`/api/v1/bank-reconciliation/results/${resultId}`, {
        method: 'PATCH',
        body: JSON.stringify({ matchStatus }),
      });
      if (selectedJob) await loadJobDetail(selectedJob.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update match status');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Bank Reconciliation
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Standalone CSV/XLSX bank vs ledger matching with duplicate detection, explanations, and immutable source preservation.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setRunOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            New Reconciliation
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
        <div className="h-44 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : jobs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <GitCompare className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-2 text-sm text-slate-500">No bank reconciliation runs yet.</p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-2">
            {jobs.map((j) => (
              <button
                key={j.id}
                type="button"
                onClick={() => void loadJobDetail(j.id)}
                className={`w-full rounded-xl border p-3.5 text-left transition ${
                  selectedJob?.id === j.id
                    ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                    : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">
                    {new Date(j.createdAt).toLocaleDateString()}
                  </span>
                  <StatusBadge status={j.status} />
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  Exact: {j.summary.exactMatched} · Suggested: {j.summary.suggestedMatches} ·
                  Unmatched: {j.summary.unmatchedLeft + j.summary.unmatchedRight}
                </div>
              </button>
            ))}
          </div>

          {selectedJob && (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
                <div className="text-sm font-semibold">
                  Exact: {selectedJob.summary.exactMatched} | Suggested:{' '}
                  {selectedJob.summary.suggestedMatches} | Duplicates:{' '}
                  {selectedJob.summary.duplicateCandidates}
                </div>
                {(isOwner || hasPermission('reports.export')) && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void downloadProtectedFile(
                          `/api/v1/bank-reconciliation/jobs/${selectedJob.id}/export?format=xlsx`,
                          `bank-recon-${selectedJob.id}.xlsx`,
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700"
                    >
                      <Download className="h-3.5 w-3.5" /> Excel
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void downloadProtectedFile(
                          `/api/v1/bank-reconciliation/jobs/${selectedJob.id}/export?format=pdf`,
                          `bank-recon-${selectedJob.id}.pdf`,
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700"
                    >
                      <Download className="h-3.5 w-3.5" /> PDF
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                {results.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <StatusBadge status={r.matchStatus} />
                        <span>Conf {Math.round(r.confidence * 100)}%</span>
                      </div>
                      <p className="mt-1 text-slate-600 dark:text-slate-300">{r.explanation}</p>
                    </div>
                    {canEdit && r.matchStatus === 'SUGGESTED_MATCH' && (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleResolve(r.id, 'APPROVED')}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-white"
                        >
                          <Check className="h-3 w-3" /> Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleResolve(r.id, 'MISMATCH')}
                          className="rounded border border-slate-300 px-2.5 py-1 dark:border-slate-700"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {runOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleRun}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Run Bank Reconciliation
            </h2>
            <div className="mt-4 space-y-3">
              <select
                required
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.businessName}
                  </option>
                ))}
              </select>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  <Upload className="mr-1 inline h-3.5 w-3.5" /> Bank Statement (CSV/XLSX)
                </label>
                <input
                  type="file"
                  required
                  accept=".csv,.xlsx"
                  onChange={(e) => setBankFile(e.target.files?.[0] || null)}
                  className="mt-1 w-full text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  <Upload className="mr-1 inline h-3.5 w-3.5" /> Ledger Export (CSV/XLSX)
                </label>
                <input
                  type="file"
                  required
                  accept=".csv,.xlsx"
                  onChange={(e) => setLedgerFile(e.target.files?.[0] || null)}
                  className="mt-1 w-full text-xs"
                />
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setRunOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
              >
                {saving ? 'Matching...' : 'Run Matching'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
