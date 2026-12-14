import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, Plus, ShieldCheck, Upload } from 'lucide-react';
import { ApiError, apiRequest, downloadProtectedFile } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface GstMismatch {
  type: string;
  severity: string;
  invoiceNumber: string;
  explanation: string;
  sourceDocument: string;
  sourceReference?: string;
}

interface GstRecordItem {
  id?: string;
  _id?: string;
  clientId: string;
  financialYear: string;
  period: string;
  recordType: string;
  title: string;
  portalIntegrationStatus: string;
  status: string;
  missingDocuments: string[];
  mismatches?: GstMismatch[];
  summary: {
    booksCount: number;
    gstCount: number;
    totalBooksTaxable: number;
    totalBooksTax: number;
    mismatchCount: number;
  };
}

interface ClientOption {
  id: string;
  businessName: string;
}

export function GstAssistantPage() {
  const { membership, hasPermission } = useAuth();
  const isOwner = membership?.role === 'CA_OWNER';
  const canEdit = hasPermission('audit.review') || hasPermission('documents.upload');

  const [records, setRecords] = useState<GstRecordItem[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [selected, setSelected] = useState<GstRecordItem | null>(null);
  const [filterClient, setFilterClient] = useState('');
  const [filterFy, setFilterFy] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [importOpen, setImportOpen] = useState(false);
  const [importForm, setImportForm] = useState({
    clientId: '',
    title: '',
    financialYear: '2025-26',
    period: 'FY 2025-26',
    recordType: 'RECONCILIATION',
  });
  const [booksFile, setBooksFile] = useState<File | null>(null);
  const [gstFile, setGstFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (filterClient) qs.set('clientId', filterClient);
      if (filterFy) qs.set('financialYear', filterFy);
      const [recRes, cRes] = await Promise.all([
        apiRequest<{ records: GstRecordItem[] }>(`/api/v1/gst/records?${qs.toString()}`),
        apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100').catch(() => ({
          clients: [],
        })),
      ]);
      setRecords(recRes.records);
      setClients(cRes.clients);
      if (cRes.clients.length > 0) {
        setImportForm((p) => ({ ...p, clientId: p.clientId || cRes.clients[0].id }));
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load GST records');
    } finally {
      setLoading(false);
    }
  }, [filterClient, filterFy]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const loadDetail = async (id: string) => {
    try {
      const res = await apiRequest<{ record: GstRecordItem }>(`/api/v1/gst/records/${id}`);
      setSelected(res.record);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load GST record details');
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!booksFile && !gstFile) {
      setError('Attach a books register CSV/XLSX and/or GST data CSV/XLSX.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('clientId', importForm.clientId);
      fd.append('title', importForm.title || `GST Reconciliation (${importForm.period})`);
      fd.append('financialYear', importForm.financialYear);
      fd.append('period', importForm.period);
      fd.append('recordType', importForm.recordType);
      if (booksFile) fd.append('booksFile', booksFile);
      if (gstFile) fd.append('gstFile', gstFile);

      const res = await apiRequest<{ record: GstRecordItem }>('/api/v1/gst/import', {
        method: 'POST',
        body: fd,
      });
      setImportOpen(false);
      setBooksFile(null);
      setGstFile(null);
      setSelected(res.record);
      setBanner('GST registers imported & analyzed. Original files preserved immutably.');
      await loadRecords();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'GST import failed');
    } finally {
      setSaving(false);
    }
  };

  const handleReview = async (id: string) => {
    try {
      const res = await apiRequest<{ record: GstRecordItem }>(`/api/v1/gst/records/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'UNDER_REVIEW', reviewNote: 'Checked by staff' }),
      });
      setSelected(res.record);
      setBanner('GST record marked Under Review.');
      await loadRecords();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Review failed');
    }
  };

  const handleApprove = async (id: string) => {
    try {
      const res = await apiRequest<{ record: GstRecordItem }>(`/api/v1/gst/records/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ reviewNote: 'Approved by CA Owner' }),
      });
      setSelected(res.record);
      setBanner('GST reconciliation approved by CA Owner.');
      await loadRecords();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Approval failed');
    }
  };

  const selectedId = selected?.id || selected?._id;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">GST Assistant</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Import CSV/XLSX sales &amp; purchase registers vs GST data, validate GSTIN &amp; tax math, and review mismatches. No live GST portal filing is claimed.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            Import GST Registers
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

      <div className="flex flex-wrap gap-3">
        <select
          value={filterClient}
          onChange={(e) => setFilterClient(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        >
          <option value="">All Assigned Clients</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.businessName}
            </option>
          ))}
        </select>
        <input
          type="text"
          placeholder="Filter FY (e.g. 2025-26)"
          value={filterFy}
          onChange={(e) => setFilterFy(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        />
      </div>

      {loading ? (
        <div className="h-44 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : records.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <FileSpreadsheet className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-2 text-sm text-slate-500">
            No GST reconciliation runs yet. Import CSV/XLSX files to detect mismatches.
          </p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-2">
            {records.map((r) => {
              const id = r.id || r._id || '';
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => void loadDetail(id)}
                  className={`w-full rounded-xl border p-3.5 text-left transition ${
                    selectedId === id
                      ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                      : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                      {r.title}
                    </span>
                    <StatusBadge status={r.status} />
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    FY {r.financialYear} · {r.summary.booksCount} books / {r.summary.gstCount} GST ·{' '}
                    {r.summary.mismatchCount} mismatch(es)
                  </div>
                </button>
              );
            })}
          </div>

          {selected && selectedId && (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    {selected.title}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Portal Mode: Manual CSV/XLSX Import (No Live GSTN Filing)
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {(isOwner || hasPermission('reports.export')) && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void downloadProtectedFile(
                            `/api/v1/gst/records/${selectedId}/export?format=xlsx`,
                            `gst-${selectedId}.xlsx`,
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
                            `/api/v1/gst/records/${selectedId}/export?format=pdf`,
                            `gst-${selectedId}.pdf`,
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700"
                      >
                        <Download className="h-3.5 w-3.5" /> PDF
                      </button>
                    </>
                  )}
                  {canEdit && selected.status === 'DRAFT' && (
                    <button
                      type="button"
                      onClick={() => void handleReview(selectedId)}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 px-2.5 py-1 text-xs text-indigo-700 dark:border-indigo-900 dark:text-indigo-300"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Mark Reviewed
                    </button>
                  )}
                  {isOwner && selected.status !== 'CA_APPROVED' && (
                    <button
                      type="button"
                      onClick={() => void handleApprove(selectedId)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-medium text-white"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" /> CA Approve
                    </button>
                  )}
                </div>
              </div>

              {selected.missingDocuments.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  Missing Client Documents for FY {selected.financialYear}:{' '}
                  {selected.missingDocuments.join(', ')}
                </div>
              )}

              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase text-slate-500">
                  Detected Mismatches ({selected.mismatches?.length || 0})
                </h3>
                {!selected.mismatches || selected.mismatches.length === 0 ? (
                  <p className="text-xs text-emerald-600">No discrepancies detected.</p>
                ) : (
                  selected.mismatches.map((m, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">
                          {m.type} · {m.invoiceNumber}
                        </span>
                        <StatusBadge status={m.severity} />
                      </div>
                      <p className="mt-1 text-slate-600 dark:text-slate-300">{m.explanation}</p>
                      <div className="mt-1 text-[11px] text-slate-400">
                        Source: {m.sourceDocument}{' '}
                        {m.sourceReference ? `(${m.sourceReference})` : ''}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleImport}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Import GST Registers (CSV / XLSX)
            </h2>
            <div className="mt-4 space-y-3">
              <select
                required
                value={importForm.clientId}
                onChange={(e) => setImportForm({ ...importForm, clientId: e.target.value })}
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
                placeholder="Reconciliation Title"
                value={importForm.title}
                onChange={(e) => setImportForm({ ...importForm, title: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  value={importForm.financialYear}
                  onChange={(e) => setImportForm({ ...importForm, financialYear: e.target.value })}
                  placeholder="FY (2025-26)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <input
                  type="text"
                  value={importForm.period}
                  onChange={(e) => setImportForm({ ...importForm, period: e.target.value })}
                  placeholder="Period"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  <Upload className="mr-1 inline h-3.5 w-3.5" /> Books Register (CSV/XLSX)
                </label>
                <input
                  type="file"
                  accept=".csv,.xlsx"
                  onChange={(e) => setBooksFile(e.target.files?.[0] || null)}
                  className="mt-1 w-full text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  <Upload className="mr-1 inline h-3.5 w-3.5" /> Imported GST Data (GSTR-1/2B CSV/XLSX)
                </label>
                <input
                  type="file"
                  accept=".csv,.xlsx"
                  onChange={(e) => setGstFile(e.target.files?.[0] || null)}
                  className="mt-1 w-full text-xs"
                />
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
              >
                {saving ? 'Processing...' : 'Import & Analyze'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
