import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, Download } from 'lucide-react';
import { ApiError, apiRequest, downloadProtectedFile } from '../api/client.ts';
import { useAuth } from '../context/AuthContext.tsx';

const REPORT_OPTIONS = [
  { key: 'office-overview', label: 'Office Overview' },
  { key: 'client-activity', label: 'Client Activity' },
  { key: 'employee-workload', label: 'Employee Workload & Tasks' },
  { key: 'pending-documents', label: 'Pending Document Requests' },
  { key: 'reminder-history', label: 'Reminder & Notification History' },
  { key: 'gst-reconciliation', label: 'GST Reconciliation Summary' },
  { key: 'itr-summary', label: 'ITR Preparation Summary' },
  { key: 'bank-reconciliation', label: 'Bank Reconciliation Summary' },
  { key: 'audit-findings', label: 'Audit Findings & Working Papers' },
  { key: 'activity-logs', label: 'Office Activity & Audit Logs' },
];

interface ClientOption {
  id: string;
  businessName: string;
}

export function ReportsPage() {
  const { membership, hasPermission } = useAuth();
  const canExport = membership?.role === 'CA_OWNER' || hasPermission('reports.export');

  const [reportType, setReportType] = useState('office-overview');
  const [clientId, setClientId] = useState('');
  const [financialYear, setFinancialYear] = useState('');
  const [page, setPage] = useState(1);
  const [clients, setClients] = useState<ClientOption[]>([]);

  const [title, setTitle] = useState('');
  const [columns, setColumns] = useState<Array<{ header: string; key: string }>>([]);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100')
      .then((res) => setClients(res.clients))
      .catch(() => undefined);
  }, []);

  const buildQueryString = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page), limit: '20' });
    if (clientId) qs.set('clientId', clientId);
    if (financialYear.trim()) qs.set('financialYear', financialYear.trim());
    return qs.toString();
  }, [page, clientId, financialYear]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{
        title: string;
        columns: Array<{ header: string; key: string }>;
        rows: Array<Record<string, unknown>>;
        pagination: { totalPages: number };
      }>(`/api/v1/reports/${reportType}?${buildQueryString()}`);
      setTitle(res.title);
      setColumns(res.columns);
      setRows(res.rows);
      setTotalPages(Math.max(1, res.pagination.totalPages));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load report');
    } finally {
      setLoading(false);
    }
  }, [reportType, buildQueryString]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Reports &amp; Analytics
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            All reports and PDF/Excel exports enforce strict office isolation and assigned-client authorization.
          </p>
        </div>
        {canExport && (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() =>
                void downloadProtectedFile(
                  `/api/v1/reports/${reportType}/export?format=xlsx&${buildQueryString()}`,
                  `${reportType}.xlsx`,
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium dark:border-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              Export Excel
            </button>
            <button
              type="button"
              onClick={() =>
                void downloadProtectedFile(
                  `/api/v1/reports/${reportType}/export?format=pdf&${buildQueryString()}`,
                  `${reportType}.pdf`,
                )
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white"
            >
              <Download className="h-3.5 w-3.5" />
              Export PDF
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <select
          value={reportType}
          onChange={(e) => {
            setPage(1);
            setReportType(e.target.value);
          }}
          className="min-w-[240px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        >
          {REPORT_OPTIONS.map((opt) => (
            <option key={opt.key} value={opt.key}>
              {opt.label}
            </option>
          ))}
        </select>

        <select
          value={clientId}
          onChange={(e) => {
            setPage(1);
            setClientId(e.target.value);
          }}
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
          placeholder="Financial Year (e.g. 2025-26)"
          value={financialYear}
          onChange={(e) => {
            setPage(1);
            setFinancialYear(e.target.value);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        />
      </div>

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <BarChart3 className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-2 text-sm text-slate-500">No records found for {title}.</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
            <thead className="bg-slate-50 text-left font-semibold uppercase text-slate-500 dark:bg-slate-800/50">
              <tr>
                {columns.map((c) => (
                  <th key={c.key} className="px-4 py-3">
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r, idx) => (
                <tr key={idx}>
                  {columns.map((c) => (
                    <td key={c.key} className="px-4 py-2.5 text-slate-700 dark:text-slate-200">
                      {String(r[c.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
            className="rounded border border-slate-300 px-3 py-1 disabled:opacity-40 dark:border-slate-700"
          >
            Previous
          </button>
          <span>
            Page {page} of {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="rounded border border-slate-300 px-3 py-1 disabled:opacity-40 dark:border-slate-700"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
