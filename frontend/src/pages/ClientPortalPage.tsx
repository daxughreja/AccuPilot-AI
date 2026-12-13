import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileText, Upload } from 'lucide-react';
import { ApiError, apiRequest, downloadProtectedFile } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';

interface PortalOverview {
  profile: {
    id: string;
    clientName: string;
    businessName: string;
    entityType: string;
    email?: string;
    phone?: string;
    address?: string;
    panMasked?: string;
    gstin?: string;
    financialYear: string;
  };
  metrics: {
    pendingRequestsCount: number;
    documentsCount: number;
  };
}

interface PortalRequest {
  id: string;
  title: string;
  description?: string;
  category: string;
  financialYear: string;
  status: string;
  fulfilledDocumentIds: string[];
  reviewerNote?: string;
}

interface PortalDoc {
  id: string;
  originalFileName: string;
  category: string;
  financialYear: string;
  sizeBytes: number;
  version: number;
  status: string;
  createdAt: string;
}

export function ClientPortalPage() {
  const [overview, setOverview] = useState<PortalOverview | null>(null);
  const [requests, setRequests] = useState<PortalRequest[]>([]);
  const [documents, setDocuments] = useState<PortalDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const loadPortal = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ov, reqs, docs] = await Promise.all([
        apiRequest<PortalOverview>('/api/v1/portal/overview'),
        apiRequest<{ requests: PortalRequest[] }>('/api/v1/portal/requests'),
        apiRequest<{ documents: PortalDoc[] }>('/api/v1/portal/documents'),
      ]);
      setOverview(ov);
      setRequests(reqs.requests);
      setDocuments(docs.documents);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load client portal');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPortal();
  }, [loadPortal]);

  const handleFulfillUpload = async (reqItem: PortalRequest, files: FileList | null) => {
    if (!files || files.length === 0 || !overview) return;
    setError('');
    try {
      const formData = new FormData();
      formData.append('clientId', overview.profile.id);
      formData.append('financialYear', reqItem.financialYear);
      formData.append('category', reqItem.category);
      formData.append('requestId', reqItem.id);
      for (const f of Array.from(files)) {
        formData.append('files', f);
      }

      await apiRequest('/api/v1/documents/upload', {
        method: 'POST',
        body: formData,
      });
      setBanner(`Uploaded file(s) for "${reqItem.title}".`);
      await loadPortal();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed');
    }
  };

  if (loading) {
    return <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
          {overview?.profile.businessName || 'Client Portal'}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {overview?.profile.clientName} · FY {overview?.profile.financialYear} · PAN{' '}
          {overview?.profile.panMasked || '—'}
        </p>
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

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium uppercase text-slate-500">
            Pending Document Requests
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900 dark:text-white">
            {overview?.metrics.pendingRequestsCount ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium uppercase text-slate-500">Shared Documents</div>
          <div className="mt-2 text-3xl font-bold text-slate-900 dark:text-white">
            {overview?.metrics.documentsCount ?? 0}
          </div>
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">
          Requested Documents Checklist
        </h2>
        {requests.length === 0 ? (
          <p className="text-sm text-slate-500">No document requests at this time.</p>
        ) : (
          requests.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">{r.title}</span>
                  <StatusBadge status={r.status} />
                </div>
                {r.description && <p className="mt-1 text-xs text-slate-500">{r.description}</p>}
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700">
                <Upload className="h-3.5 w-3.5" />
                Upload File
                <input
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleFulfillUpload(r, e.target.files)}
                />
              </label>
            </div>
          ))
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">My Documents</h2>
        {documents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
            <FileText className="mx-auto h-8 w-8 text-slate-400" />
            <p className="mt-2 text-sm text-slate-500">No documents uploaded yet.</p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {documents.map((doc) => (
              <div key={doc.id} className="flex items-center justify-between px-4 py-3 text-sm">
                <div>
                  <div className="font-medium text-slate-900 dark:text-white">
                    {doc.originalFileName}
                  </div>
                  <div className="text-xs text-slate-500">
                    FY {doc.financialYear} · {doc.category} · v{doc.version}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void downloadProtectedFile(
                      `/api/v1/documents/${doc.id}/download`,
                      doc.originalFileName,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
