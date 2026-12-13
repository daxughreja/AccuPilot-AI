import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Download,
  FileText,
  Folder,
  History,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { ApiError, apiRequest, downloadProtectedFile } from '../api/client.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface ClientOption {
  id: string;
  businessName: string;
  clientName: string;
}

interface DocumentItem {
  id: string;
  clientId: string;
  financialYear: string;
  category: string;
  folderPath: string;
  documentGroupId: string;
  originalFileName: string;
  sizeBytes: number;
  version: number;
  status: string;
  createdAt: string;
  history: Array<{ action: string; actorRole: string; timestamp: string; details?: string }>;
}

interface FolderSummary {
  financialYear: string;
  category: string;
  count: number;
}

interface DocumentRequestItem {
  id: string;
  clientId: string;
  title: string;
  category: string;
  financialYear: string;
  status: string;
  fulfilledDocumentIds: string[];
  clientResponseNote?: string;
  reviewerNote?: string;
  createdAt: string;
}

export function DocumentsPage() {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<'docs' | 'requests'>('docs');
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [folders, setFolders] = useState<FolderSummary[]>([]);
  const [requests, setRequests] = useState<DocumentRequestItem[]>([]);

  const [selectedClientId, setSelectedClientId] = useState('');
  const [fyFilter, setFyFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadForm, setUploadForm] = useState({
    clientId: '',
    financialYear: '2025-26',
    category: 'BANK_STATEMENTS',
    description: '',
    documentGroupId: '',
  });
  const [selectedFiles, setSelectedFiles] = useState<FileList | null>(null);

  const [reqOpen, setReqOpen] = useState(false);
  const [reqForm, setReqForm] = useState({
    clientId: '',
    title: '',
    category: 'BANK_STATEMENTS',
    financialYear: '2025-26',
    description: '',
  });

  const [versionsTarget, setVersionsTarget] = useState<DocumentItem | null>(null);
  const [versionsList, setVersionsList] = useState<DocumentItem[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<DocumentItem | null>(null);
  const [saving, setSaving] = useState(false);

  const loadClients = useCallback(async () => {
    try {
      const res = await apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100');
      setClients(res.clients);
      if (res.clients.length > 0) {
        setUploadForm((prev) => ({ ...prev, clientId: prev.clientId || res.clients[0].id }));
        setReqForm((prev) => ({ ...prev, clientId: prev.clientId || res.clients[0].id }));
      }
    } catch {
      // ignore if missing clients.view
    }
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (selectedClientId) qs.set('clientId', selectedClientId);
      if (fyFilter) qs.set('financialYear', fyFilter);
      if (categoryFilter) qs.set('category', categoryFilter);
      if (search.trim()) qs.set('search', search.trim());

      const [docRes, reqRes] = await Promise.all([
        apiRequest<{ documents: DocumentItem[]; folders: FolderSummary[] }>(
          `/api/v1/documents?${qs.toString()}`,
        ),
        apiRequest<{ requests: DocumentRequestItem[] }>(
          `/api/v1/document-requests${selectedClientId ? `?clientId=${selectedClientId}` : ''}`,
        ),
      ]);
      setDocuments(docRes.documents);
      setFolders(docRes.folders);
      setRequests(reqRes.requests);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load documents');
    } finally {
      setLoading(false);
    }
  }, [selectedClientId, fyFilter, categoryFilter, search]);

  useEffect(() => {
    void loadClients();
  }, [loadClients]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFiles || selectedFiles.length === 0) {
      setError('Select at least one file to upload.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const formData = new FormData();
      formData.append('clientId', uploadForm.clientId);
      formData.append('financialYear', uploadForm.financialYear);
      formData.append('category', uploadForm.category);
      if (uploadForm.description) formData.append('description', uploadForm.description);
      if (uploadForm.documentGroupId) {
        formData.append('documentGroupId', uploadForm.documentGroupId);
      }
      for (const file of Array.from(selectedFiles)) {
        formData.append('files', file);
      }

      await apiRequest('/api/v1/documents/upload', {
        method: 'POST',
        body: formData,
      });
      setUploadOpen(false);
      setSelectedFiles(null);
      setUploadForm((prev) => ({ ...prev, documentGroupId: '', description: '' }));
      setBanner('Files uploaded securely to private storage.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await apiRequest('/api/v1/document-requests', {
        method: 'POST',
        body: JSON.stringify(reqForm),
      });
      setReqOpen(false);
      setReqForm((prev) => ({ ...prev, title: '', description: '' }));
      setBanner('Document request sent to client portal.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create request');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenVersions = async (doc: DocumentItem) => {
    try {
      const res = await apiRequest<{ versions: DocumentItem[] }>(
        `/api/v1/documents/${doc.id}/versions`,
      );
      setVersionsTarget(doc);
      setVersionsList(res.versions);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load versions');
    }
  };

  const handleArchive = async (doc: DocumentItem) => {
    try {
      await apiRequest(`/api/v1/documents/${doc.id}/archive`, { method: 'POST' });
      setBanner(`${doc.originalFileName} archived.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Archive failed');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/documents/${deleteTarget.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ reason: 'Removed from active workspace by authorized staff' }),
      });
      setDeleteTarget(null);
      setBanner('Document marked deleted with preserved audit history.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed');
    } finally {
      setSaving(false);
    }
  };

  const handleReviewRequest = async (reqId: string, status: 'APPROVED' | 'REJECTED') => {
    try {
      await apiRequest(`/api/v1/document-requests/${reqId}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setBanner(`Request marked ${status}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Review failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Document Management &amp; Requests
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Private encrypted storage with immutable originals, versioning, and client requests.
          </p>
        </div>
        <div className="flex gap-2">
          {hasPermission('documents.upload') && (
            <>
              <button
                type="button"
                onClick={() => setReqOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Plus className="h-4 w-4" />
                Request Document
              </button>
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                <Upload className="h-4 w-4" />
                Upload Files
              </button>
            </>
          )}
        </div>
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

      {/* Tabs */}
      <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setTab('docs')}
          className={`border-b-2 px-4 py-2 text-sm font-medium ${
            tab === 'docs'
              ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
              : 'border-transparent text-slate-500'
          }`}
        >
          Documents ({documents.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('requests')}
          className={`border-b-2 px-4 py-2 text-sm font-medium ${
            tab === 'requests'
              ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
              : 'border-transparent text-slate-500'
          }`}
        >
          Client Document Requests ({requests.length})
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3">
        <select
          value={selectedClientId}
          onChange={(e) => setSelectedClientId(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        >
          <option value="">All Assigned Clients</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.businessName}
            </option>
          ))}
        </select>
        {tab === 'docs' && (
          <>
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Search filenames, tags, descriptions..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            {(fyFilter || categoryFilter) && (
              <button
                type="button"
                onClick={() => {
                  setFyFilter('');
                  setCategoryFilter('');
                }}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs dark:border-slate-700"
              >
                Clear Folder Filter
              </button>
            )}
          </>
        )}
      </div>

      {tab === 'docs' && folders.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {folders.map((f) => (
            <button
              key={`${f.financialYear}-${f.category}`}
              type="button"
              onClick={() => {
                setFyFilter(f.financialYear);
                setCategoryFilter(f.category);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                fyFilter === f.financialYear && categoryFilter === f.category
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
              }`}
            >
              <Folder className="h-3.5 w-3.5 text-amber-500" />
              {f.financialYear} / {f.category} ({f.count})
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="h-44 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : tab === 'docs' ? (
        documents.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
            <FileText className="mx-auto h-10 w-10 text-slate-400" />
            <p className="mt-2 text-sm text-slate-500">No documents found.</p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 dark:bg-slate-800/50">
                <tr>
                  <th className="px-4 py-3">Document</th>
                  <th className="px-4 py-3">Folder (FY / Category)</th>
                  <th className="px-4 py-3">Version</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {documents.map((doc) => (
                  <tr key={doc.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900 dark:text-white">
                        {doc.originalFileName}
                      </div>
                      <div className="text-xs text-slate-500">
                        {(doc.sizeBytes / 1024).toFixed(1)} KB ·{' '}
                        {new Date(doc.createdAt).toLocaleDateString()}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                      {doc.folderPath}
                    </td>
                    <td className="px-4 py-3 text-xs font-medium">v{doc.version}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={doc.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1.5">
                        {hasPermission('documents.download') && (
                          <button
                            type="button"
                            onClick={() =>
                              void downloadProtectedFile(
                                `/api/v1/documents/${doc.id}/download`,
                                doc.originalFileName,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Download
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleOpenVersions(doc)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          <History className="h-3.5 w-3.5" />
                          History
                        </button>
                        {hasPermission('documents.upload') && (
                          <button
                            type="button"
                            onClick={() => {
                              setUploadForm({
                                clientId: doc.clientId,
                                financialYear: doc.financialYear,
                                category: doc.category,
                                description: '',
                                documentGroupId: doc.documentGroupId,
                              });
                              setUploadOpen(true);
                            }}
                            className="rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            New Version
                          </button>
                        )}
                        {hasPermission('documents.delete') && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleArchive(doc)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                            >
                              <Archive className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(doc)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs text-rose-600 hover:bg-rose-50 dark:border-slate-700 dark:hover:bg-rose-950/30"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="space-y-3">
          {requests.map((r) => (
            <div
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">{r.title}</span>
                  <StatusBadge status={r.status} />
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  FY {r.financialYear} · {r.category} · {r.fulfilledDocumentIds.length} file(s)
                  uploaded
                </div>
                {r.clientResponseNote && (
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    Client note: {r.clientResponseNote}
                  </p>
                )}
              </div>
              {r.status === 'SUBMITTED' && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void handleReviewRequest(r.id, 'APPROVED')}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleReviewRequest(r.id, 'REJECTED')}
                    className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white"
                  >
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Upload Modal */}
      {uploadOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleUpload}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              {uploadForm.documentGroupId ? 'Upload New Document Version' : 'Upload Client Documents'}
            </h2>
            <div className="mt-4 space-y-3">
              <select
                required
                value={uploadForm.clientId}
                onChange={(e) => setUploadForm({ ...uploadForm, clientId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.businessName}
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  value={uploadForm.financialYear}
                  onChange={(e) => setUploadForm({ ...uploadForm, financialYear: e.target.value })}
                  placeholder="FY (e.g., 2025-26)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                <input
                  type="text"
                  required
                  value={uploadForm.category}
                  onChange={(e) => setUploadForm({ ...uploadForm, category: e.target.value })}
                  placeholder="Category"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <input
                type="file"
                multiple={!uploadForm.documentGroupId}
                accept=".pdf,.xlsx,.xls,.csv,.jpg,.jpeg,.png"
                onChange={(e) => setSelectedFiles(e.target.files)}
                className="w-full text-sm"
              />
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setUploadOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
              >
                {saving ? 'Uploading...' : 'Upload'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Request Document Modal */}
      {reqOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreateRequest}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Request Document from Client
            </h2>
            <div className="mt-4 space-y-3">
              <select
                required
                value={reqForm.clientId}
                onChange={(e) => setReqForm({ ...reqForm, clientId: e.target.value })}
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
                placeholder="Document title (e.g., HDFC Bank Statement FY 2025-26)"
                value={reqForm.title}
                onChange={(e) => setReqForm({ ...reqForm, title: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <textarea
                rows={2}
                placeholder="Instructions for client (optional)"
                value={reqForm.description}
                onChange={(e) => setReqForm({ ...reqForm, description: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setReqOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
              >
                Send Request
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Version History Modal */}
      {versionsTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Version &amp; Audit History — {versionsTarget.originalFileName}
            </h3>
            <div className="mt-4 space-y-3">
              {versionsList.map((v) => (
                <div
                  key={v.id}
                  className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                >
                  <div className="flex items-center justify-between font-semibold">
                    <span>
                      Version {v.version} — {v.originalFileName}
                    </span>
                    <StatusBadge status={v.status} />
                  </div>
                  <div className="mt-2 space-y-1 text-slate-500">
                    {v.history.map((h, idx) => (
                      <div key={idx}>
                        {h.action} ({h.actorRole}) · {new Date(h.timestamp).toLocaleString()}
                        {h.details ? ` — ${h.details}` : ''}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setVersionsTarget(null)}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete Document?"
        description={`Mark ${deleteTarget?.originalFileName} as deleted? Its audit history remains preserved.`}
        confirmLabel="Delete"
        loading={saving}
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
