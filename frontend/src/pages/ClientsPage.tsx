import React, { useCallback, useEffect, useState } from 'react';
import type { ClientEntityType } from '@accupilot/shared';
import { Archive, Building2, Eye, Plus, RotateCcw, Search, UserPlus } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface ClientRow {
  id: string;
  clientName: string;
  businessName: string;
  entityType: ClientEntityType;
  email?: string;
  phone?: string;
  panMasked?: string;
  gstin?: string;
  financialYear: string;
  status: string;
  bankAccountMasked?: string;
  portalUserId?: string;
  assignedEmployees?: Array<{ id: string; fullName: string; email: string }>;
}

const ENTITY_TYPES: ClientEntityType[] = [
  'INDIVIDUAL',
  'BUSINESS',
  'PROPRIETORSHIP',
  'PARTNERSHIP',
  'LLP',
  'PRIVATE_LIMITED',
  'OTHER',
];

export function ClientsPage() {
  const { membership, hasPermission } = useAuth();
  const isOwner = membership?.role === 'CA_OWNER';

  const [clients, setClients] = useState<ClientRow[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ACTIVE' | 'ARCHIVED' | 'ALL'>('ACTIVE');
  const [entityFilter, setEntityFilter] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    clientName: '',
    businessName: '',
    entityType: 'PRIVATE_LIMITED' as ClientEntityType,
    email: '',
    phone: '',
    pan: '',
    gstin: '',
    financialYear: '2025-26',
    bankAccountNumber: '',
  });

  const [archiveTarget, setArchiveTarget] = useState<ClientRow | null>(null);
  const [revealed, setRevealed] = useState<{
    client: ClientRow;
    pan: string | null;
    bankAccountNumber: string | null;
  } | null>(null);
  const [portalTarget, setPortalTarget] = useState<ClientRow | null>(null);
  const [portalForm, setPortalForm] = useState({ email: '', password: '' });
  const [saving, setSaving] = useState(false);

  const loadClients = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        page: String(page),
        limit: '15',
        status: statusFilter,
      });
      if (search.trim()) qs.set('search', search.trim());
      if (entityFilter) qs.set('entityType', entityFilter);

      const res = await apiRequest<{
        clients: ClientRow[];
        pagination?: { page: number; totalPages: number };
      }>(`/api/v1/clients?${qs.toString()}`);
      setClients(res.clients);
      setTotalPages(res.pagination?.totalPages || 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load clients');
    } finally {
      setLoading(false);
    }
  }, [page, search, statusFilter, entityFilter]);

  useEffect(() => {
    void loadClients();
  }, [loadClients]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await apiRequest('/api/v1/clients', {
        method: 'POST',
        body: JSON.stringify({
          clientName: form.clientName,
          businessName: form.businessName,
          entityType: form.entityType,
          financialYear: form.financialYear,
          ...(form.email ? { email: form.email } : {}),
          ...(form.phone ? { phone: form.phone } : {}),
          ...(form.pan ? { pan: form.pan } : {}),
          ...(form.gstin ? { gstin: form.gstin } : {}),
          ...(form.bankAccountNumber ? { bankAccountNumber: form.bankAccountNumber } : {}),
        }),
      });
      setCreateOpen(false);
      setForm({
        clientName: '',
        businessName: '',
        entityType: 'PRIVATE_LIMITED',
        email: '',
        phone: '',
        pan: '',
        gstin: '',
        financialYear: '2025-26',
        bankAccountNumber: '',
      });
      setBanner('Client created securely with masked identifiers.');
      await loadClients();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create client');
    } finally {
      setSaving(false);
    }
  };

  const handleArchive = async () => {
    if (!archiveTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/clients/${archiveTarget.id}`, { method: 'DELETE' });
      setArchiveTarget(null);
      setBanner(`${archiveTarget.businessName} archived.`);
      await loadClients();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Archive failed');
    } finally {
      setSaving(false);
    }
  };

  const handleRestore = async (c: ClientRow) => {
    try {
      await apiRequest(`/api/v1/clients/${c.id}/restore`, { method: 'POST' });
      setBanner(`${c.businessName} restored to active status.`);
      await loadClients();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Restore failed');
    }
  };

  const handleReveal = async (c: ClientRow) => {
    try {
      const res = await apiRequest<{ pan: string | null; bankAccountNumber: string | null }>(
        `/api/v1/clients/${c.id}/reveal-sensitive`,
        { method: 'POST' },
      );
      setRevealed({ client: c, ...res });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Reveal denied');
    }
  };

  const handleInvitePortal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!portalTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/clients/${portalTarget.id}/portal-access`, {
        method: 'POST',
        body: JSON.stringify(portalForm),
      });
      setBanner(`Client portal access created for ${portalTarget.businessName}.`);
      setPortalTarget(null);
      setPortalForm({ email: '', password: '' });
      await loadClients();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Portal creation failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Clients</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Sensitive PAN and bank account identifiers remain encrypted at rest and masked by default.
          </p>
        </div>
        {hasPermission('clients.create') && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            Add Client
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

      {/* Search & Filters */}
      <div className="flex flex-wrap gap-3">
        <div className="relative min-w-[240px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            placeholder="Search by business, client name, GSTIN, email..."
            value={search}
            onChange={(e) => {
              setPage(1);
              setSearch(e.target.value);
            }}
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
        </div>
        <select
          value={entityFilter}
          onChange={(e) => {
            setPage(1);
            setEntityFilter(e.target.value);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        >
          <option value="">All Entity Types</option>
          {ENTITY_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => {
            setPage(1);
            setStatusFilter(e.target.value as 'ACTIVE' | 'ARCHIVED' | 'ALL');
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        >
          <option value="ACTIVE">Active</option>
          <option value="ARCHIVED">Archived</option>
          <option value="ALL">All Statuses</option>
        </select>
      </div>

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : clients.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <Building2 className="mx-auto h-10 w-10 text-slate-400" />
          <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
            No matching clients
          </h3>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-3">Client / Business</th>
                <th className="px-4 py-3">Entity / FY</th>
                <th className="px-4 py-3">Identifiers (Masked)</th>
                <th className="px-4 py-3">Assigned Staff</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {clients.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900 dark:text-white">
                      {c.businessName}
                    </div>
                    <div className="text-xs text-slate-500">
                      {c.clientName} {c.email ? `· ${c.email}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                    <div>{c.entityType}</div>
                    <div className="text-slate-400">FY {c.financialYear}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                    <div>PAN: {c.panMasked || '—'}</div>
                    <div>GSTIN: {c.gstin || '—'}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                    {c.assignedEmployees && c.assignedEmployees.length > 0
                      ? c.assignedEmployees.map((e) => e.fullName).join(', ')
                      : 'Unassigned'}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={c.status} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex flex-wrap justify-end gap-1.5">
                      {isOwner && (c.panMasked || c.bankAccountMasked) && (
                        <button
                          type="button"
                          onClick={() => handleReveal(c)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Reveal
                        </button>
                      )}
                      {isOwner && !c.portalUserId && (
                        <button
                          type="button"
                          onClick={() => setPortalTarget(c)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          <UserPlus className="h-3.5 w-3.5" />
                          Portal
                        </button>
                      )}
                      {hasPermission('clients.delete') && c.status === 'ACTIVE' && (
                        <button
                          type="button"
                          onClick={() => setArchiveTarget(c)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs text-rose-600 hover:bg-rose-50 dark:border-slate-700 dark:hover:bg-rose-950/30"
                        >
                          <Archive className="h-3.5 w-3.5" />
                          Archive
                        </button>
                      )}
                      {hasPermission('clients.delete') && c.status === 'ARCHIVED' && (
                        <button
                          type="button"
                          onClick={() => handleRestore(c)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs text-emerald-600 hover:bg-emerald-50 dark:border-slate-700 dark:hover:bg-emerald-950/30"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Restore
                        </button>
                      )}
                    </div>
                  </td>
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
            className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 dark:border-slate-700"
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
            className="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 dark:border-slate-700"
          >
            Next
          </button>
        </div>
      )}

      {/* Create Client Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreate}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Add Client</h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                required
                placeholder="Client Contact Name"
                value={form.clientName}
                onChange={(e) => setForm({ ...form, clientName: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="text"
                required
                placeholder="Business / Entity Name"
                value={form.businessName}
                onChange={(e) => setForm({ ...form, businessName: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <select
                value={form.entityType}
                onChange={(e) =>
                  setForm({ ...form, entityType: e.target.value as ClientEntityType })
                }
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {ENTITY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Financial Year (e.g., 2025-26)"
                value={form.financialYear}
                onChange={(e) => setForm({ ...form, financialYear: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="email"
                placeholder="Email (optional)"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="text"
                placeholder="Phone (optional)"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="text"
                placeholder="PAN (encrypted at rest)"
                value={form.pan}
                onChange={(e) => setForm({ ...form, pan: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="text"
                placeholder="GSTIN (optional)"
                value={form.gstin}
                onChange={(e) => setForm({ ...form, gstin: e.target.value })}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="text"
                placeholder="Bank Account Number (encrypted)"
                value={form.bankAccountNumber}
                onChange={(e) => setForm({ ...form, bankAccountNumber: e.target.value })}
                className="sm:col-span-2 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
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
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                {saving ? 'Saving...' : 'Create Client'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Sensitive Reveal Modal */}
      {revealed && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Sensitive Identifiers — {revealed.client.businessName}
            </h3>
            <p className="mt-1 text-xs text-amber-600">
              This reveal event was recorded in the immutable office audit log.
            </p>
            <div className="mt-4 space-y-2 rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-800">
              <div>
                <span className="font-medium">PAN:</span> {revealed.pan || 'Not set'}
              </div>
              <div>
                <span className="font-medium">Bank Account:</span>{' '}
                {revealed.bankAccountNumber || 'Not set'}
              </div>
            </div>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setRevealed(null)}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Client Portal Invite Modal */}
      {portalTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleInvitePortal}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Create Client Portal Login — {portalTarget.businessName}
            </h3>
            <div className="mt-4 space-y-3">
              <input
                type="email"
                required
                placeholder="Client Portal Email"
                value={portalForm.email}
                onChange={(e) => setPortalForm({ ...portalForm, email: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="Initial Password (min 8 chars)"
                value={portalForm.password}
                onChange={(e) => setPortalForm({ ...portalForm, password: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setPortalTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
              >
                Create Portal Access
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(archiveTarget)}
        title="Archive Client?"
        description={`Archive ${archiveTarget?.businessName}? Historical records are preserved and can be restored later.`}
        confirmLabel="Archive Client"
        loading={saving}
        onConfirm={handleArchive}
        onCancel={() => setArchiveTarget(null)}
      />
    </div>
  );
}
