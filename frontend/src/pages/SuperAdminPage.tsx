import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  CreditCard,
  Eye,
  HardDrive,
  LifeBuoy,
  RefreshCw,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';

interface PlatformDashboard {
  stats: {
    totalOffices: number;
    activeOffices: number;
    suspendedOffices: number;
    deactivatedOffices: number;
    totalUsers: number;
    activeUsers: number;
    openSupportRequests: number;
    activeAccessGrants: number;
    totalDocumentsCount: number;
    totalStorageMb: number;
  };
  subscriptions: {
    byPlan: Record<string, number>;
    byStatus: Record<string, number>;
    paymentAdapterStatus: string;
  };
  health: {
    backendStatus: string;
    mongoReadyState: number;
    uptimeSeconds: number;
    documentServiceAvailable: boolean;
    ocrAvailable: boolean;
    aiProvider: string;
    emailProvider: string;
  };
  recentActivity: Array<{
    id: string;
    officeId: string | null;
    actorRole: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    status: string;
    createdAt: string;
  }>;
}

interface AdminOfficeItem {
  id: string;
  name: string;
  caName: string;
  email: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED' | 'PENDING';
  financialYear: string;
  createdAt: string;
  subscription: {
    plan: 'FREE' | 'BASIC' | 'PROFESSIONAL' | 'ENTERPRISE';
    status: 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'CANCELLED';
    limits: {
      maxUsers: number;
      maxClients: number;
      maxStorageMb: number;
      maxAiJobsPerMonth: number;
      aiAuditEnabled: boolean;
    };
    paymentAdapterStatus: string;
  };
  usage: {
    usersCount: number;
    clientsCount: number;
    storageMb: number;
    aiJobsThisMonth: number;
  };
  isWritable: boolean;
}

interface AdminSupportRequest {
  id: string;
  officeId: string;
  officeName: string;
  initiatedBy: 'OFFICE' | 'SUPER_ADMIN';
  subject: string;
  description: string;
  reason: string | null;
  requestedScope: string;
  requestedDurationMinutes: number;
  status: string;
  isGrantActive: boolean;
  accessGrant: {
    scope: string;
    targetClientId: string | null;
    grantedAt: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
  } | null;
  accessLogsCount: number;
  createdAt: string;
}

export function SuperAdminPage() {
  const [dashboard, setDashboard] = useState<PlatformDashboard | null>(null);
  const [offices, setOffices] = useState<AdminOfficeItem[]>([]);
  const [supportRequests, setSupportRequests] = useState<AdminSupportRequest[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const [editingOffice, setEditingOffice] = useState<AdminOfficeItem | null>(null);
  const [subPlan, setSubPlan] = useState<AdminOfficeItem['subscription']['plan']>('FREE');
  const [subStatus, setSubStatus] = useState<AdminOfficeItem['subscription']['status']>('ACTIVE');
  const [maxUsers, setMaxUsers] = useState(3);
  const [maxClients, setMaxClients] = useState(15);
  const [maxStorageMb, setMaxStorageMb] = useState(500);
  const [aiAuditEnabled, setAiAuditEnabled] = useState(true);

  const [reqOfficeId, setReqOfficeId] = useState('');
  const [reqSubject, setReqSubject] = useState('');
  const [reqReason, setReqReason] = useState('');
  const [reqScope, setReqScope] = useState<'METADATA_ONLY' | 'SPECIFIC_CLIENT'>('METADATA_ONLY');
  const [reqDuration, setReqDuration] = useState(60);
  const [reqClientId, setReqClientId] = useState('');

  const [inspectionResult, setInspectionResult] = useState<Record<string, unknown> | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [dashRes, officesRes, supportRes] = await Promise.all([
        apiRequest<PlatformDashboard>('/api/v1/super-admin/dashboard'),
        apiRequest<{ items: AdminOfficeItem[] }>(
          `/api/v1/super-admin/offices?limit=50${search ? `&search=${encodeURIComponent(search)}` : ''}`,
        ),
        apiRequest<{ items: AdminSupportRequest[] }>('/api/v1/super-admin/support-requests'),
      ]);
      setDashboard(dashRes);
      setOffices(officesRes.items);
      setSupportRequests(supportRes.items);
      if (!reqOfficeId && officesRes.items.length > 0) {
        setReqOfficeId(officesRes.items[0].id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load platform administration');
    } finally {
      setLoading(false);
    }
  }, [search, reqOfficeId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleOfficeStatusChange = async (
    officeId: string,
    status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED',
  ) => {
    setError('');
    setMessage('');
    try {
      await apiRequest(`/api/v1/super-admin/offices/${officeId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setMessage(`Office status updated to ${status}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update office status');
    }
  };

  const openSubscriptionEditor = (office: AdminOfficeItem) => {
    setEditingOffice(office);
    setSubPlan(office.subscription.plan);
    setSubStatus(office.subscription.status);
    setMaxUsers(office.subscription.limits.maxUsers);
    setMaxClients(office.subscription.limits.maxClients);
    setMaxStorageMb(office.subscription.limits.maxStorageMb);
    setAiAuditEnabled(office.subscription.limits.aiAuditEnabled);
  };

  const handleSaveSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOffice) return;
    setError('');
    setMessage('');
    try {
      await apiRequest(`/api/v1/super-admin/offices/${editingOffice.id}/subscription`, {
        method: 'PATCH',
        body: JSON.stringify({
          plan: subPlan,
          status: subStatus,
          limits: {
            maxUsers: Number(maxUsers),
            maxClients: Number(maxClients),
            maxStorageMb: Number(maxStorageMb),
            aiAuditEnabled,
          },
        }),
      });
      setMessage(`Subscription updated for ${editingOffice.name}.`);
      setEditingOffice(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update subscription');
    }
  };

  const handleCreateSupportRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      await apiRequest('/api/v1/super-admin/support-requests', {
        method: 'POST',
        body: JSON.stringify({
          officeId: reqOfficeId,
          subject: reqSubject,
          description: reqReason,
          reason: reqReason,
          requestedScope: reqScope,
          requestedDurationMinutes: Number(reqDuration),
          ...(reqScope === 'SPECIFIC_CLIENT' && reqClientId ? { requestedClientId: reqClientId } : {}),
        }),
      });
      setReqSubject('');
      setReqReason('');
      setReqClientId('');
      setMessage(
        'Break-glass support request sent to CA Owner. Access remains blocked until CA Owner explicitly approves.',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create support request');
    }
  };

  const handleInspectSupport = async (requestId: string) => {
    setError('');
    setInspectionResult(null);
    try {
      const data = await apiRequest<{ inspection: Record<string, unknown> }>(
        `/api/v1/super-admin/support-requests/${requestId}/inspect`,
      );
      setInspectionResult(data.inspection);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Inspection access denied');
    }
  };

  if (loading && !dashboard) {
    return <div className="h-64 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Super Admin Platform Control Center
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Platform governance, subscriptions, and break-glass support metadata. Private financial documents remain strictly inaccessible without explicit CA Owner approval.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <RefreshCw className="h-4 w-4" />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}
      {message && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
          {message}
        </div>
      )}

      {dashboard && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>CA Offices</span>
                <Building2 className="h-4 w-4 text-indigo-500" />
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
                {dashboard.stats.totalOffices}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {dashboard.stats.activeOffices} active · {dashboard.stats.suspendedOffices} suspended
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Platform Users</span>
                <Users className="h-4 w-4 text-emerald-500" />
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
                {dashboard.stats.totalUsers}
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {dashboard.stats.activeUsers} active accounts
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Storage Usage</span>
                <HardDrive className="h-4 w-4 text-amber-500" />
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
                {dashboard.stats.totalStorageMb} MB
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {dashboard.stats.totalDocumentsCount} stored files
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Support &amp; Break-Glass</span>
                <LifeBuoy className="h-4 w-4 text-violet-500" />
              </div>
              <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
                {dashboard.stats.openSupportRequests} open
              </div>
              <div className="mt-1 text-xs text-slate-500">
                {dashboard.stats.activeAccessGrants} active time-limited grants
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <Activity className="h-4 w-4 text-indigo-500" />
                System Health &amp; Service Runtime
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <dt className="text-slate-500">MongoDB Ready</dt>
                  <dd className="font-semibold text-slate-900 dark:text-white">
                    {dashboard.health.mongoReadyState === 1 ? 'Connected' : 'Disconnected'}
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <dt className="text-slate-500">Python Doc Service</dt>
                  <dd className="font-semibold text-slate-900 dark:text-white">
                    {dashboard.health.documentServiceAvailable ? 'Online' : 'Offline'} (OCR:{' '}
                    {dashboard.health.ocrAvailable ? 'Ready' : 'Unavailable'})
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <dt className="text-slate-500">AI Provider</dt>
                  <dd className="font-semibold text-slate-900 dark:text-white">
                    {dashboard.health.aiProvider}
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <dt className="text-slate-500">Email Adapter</dt>
                  <dd className="font-semibold text-slate-900 dark:text-white">
                    {dashboard.health.emailProvider}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <CreditCard className="h-4 w-4 text-indigo-500" />
                Subscription Plans Overview
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-xs">
                {Object.entries(dashboard.subscriptions.byPlan).map(([plan, count]) => (
                  <span
                    key={plan}
                    className="rounded-lg border border-slate-200 px-2.5 py-1 font-medium dark:border-slate-700"
                  >
                    {plan}: {count}
                  </span>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-500">
                {Object.entries(dashboard.subscriptions.byStatus).map(([status, count]) => (
                  <span key={status}>
                    {status}: {count}
                  </span>
                ))}
              </div>
              <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
                Payment Gateway Status: <strong>{dashboard.subscriptions.paymentAdapterStatus}</strong> — automated billing provider is not connected; manage plan states and limits manually below.
              </p>
            </div>
          </div>
        </>
      )}

      {/* Offices & Subscriptions Table */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Registered CA Offices &amp; Subscription Controls
          </h2>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter offices..."
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500 dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">Office</th>
                <th className="py-2 pr-3">Office Status</th>
                <th className="py-2 pr-3">Plan / Sub Status</th>
                <th className="py-2 pr-3">Usage vs Limits</th>
                <th className="py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {offices.map((o) => (
                <tr key={o.id}>
                  <td className="py-3 pr-3">
                    <div className="font-medium text-slate-900 dark:text-white">{o.name}</div>
                    <div className="text-xs text-slate-500">
                      {o.caName} · {o.email}
                    </div>
                  </td>
                  <td className="py-3 pr-3">
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium dark:bg-slate-800">
                      {o.status}
                    </span>
                  </td>
                  <td className="py-3 pr-3">
                    <div className="font-medium">{o.subscription.plan}</div>
                    <div className="text-xs text-slate-500">
                      {o.subscription.status} {!o.isWritable ? '(Read-Only)' : ''}
                    </div>
                  </td>
                  <td className="py-3 pr-3 text-xs text-slate-600 dark:text-slate-300">
                    Users {o.usage.usersCount}/{o.subscription.limits.maxUsers} · Clients{' '}
                    {o.usage.clientsCount}/{o.subscription.limits.maxClients} · Storage{' '}
                    {o.usage.storageMb}/{o.subscription.limits.maxStorageMb} MB
                  </td>
                  <td className="py-3 text-right space-x-2">
                    <button
                      type="button"
                      onClick={() => openSubscriptionEditor(o)}
                      className="rounded-lg border border-indigo-200 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50 dark:border-indigo-900 dark:text-indigo-300"
                    >
                      Manage Plan
                    </button>
                    {o.status === 'ACTIVE' ? (
                      <button
                        type="button"
                        onClick={() => void handleOfficeStatusChange(o.id, 'SUSPENDED')}
                        className="rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300"
                      >
                        Suspend
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleOfficeStatusChange(o.id, 'ACTIVE')}
                        className="rounded-lg border border-emerald-200 px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900 dark:text-emerald-300"
                      >
                        Activate
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {editingOffice && (
          <form
            onSubmit={handleSaveSubscription}
            className="mt-4 space-y-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 dark:border-indigo-900 dark:bg-indigo-950/20"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Edit Subscription: {editingOffice.name}
              </h3>
              <button
                type="button"
                onClick={() => setEditingOffice(null)}
                className="text-xs text-slate-500 hover:underline"
              >
                Cancel
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium">Plan</label>
                <select
                  value={subPlan}
                  onChange={(e) =>
                    setSubPlan(e.target.value as AdminOfficeItem['subscription']['plan'])
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="FREE">FREE</option>
                  <option value="BASIC">BASIC</option>
                  <option value="PROFESSIONAL">PROFESSIONAL</option>
                  <option value="ENTERPRISE">ENTERPRISE</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium">Subscription Status</label>
                <select
                  value={subStatus}
                  onChange={(e) =>
                    setSubStatus(e.target.value as AdminOfficeItem['subscription']['status'])
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="TRIAL">TRIAL</option>
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="PAST_DUE">PAST_DUE</option>
                  <option value="SUSPENDED">SUSPENDED</option>
                  <option value="CANCELLED">CANCELLED</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium">Max Users</label>
                <input
                  type="number"
                  min={1}
                  value={maxUsers}
                  onChange={(e) => setMaxUsers(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Max Clients</label>
                <input
                  type="number"
                  min={1}
                  value={maxClients}
                  onChange={(e) => setMaxClients(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Max Storage (MB)</label>
                <input
                  type="number"
                  min={10}
                  value={maxStorageMb}
                  onChange={(e) => setMaxStorageMb(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <label className="flex items-center gap-2 pt-5 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={aiAuditEnabled}
                  onChange={(e) => setAiAuditEnabled(e.target.checked)}
                />
                AI Audit Enabled
              </label>
            </div>
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Save Subscription Changes
            </button>
          </form>
        )}
      </div>

      {/* Break-Glass Support Access */}
      <div className="grid gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleCreateSupportRequest}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <ShieldAlert className="h-4 w-4 text-amber-500" />
            Request Audited Break-Glass Support Access
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium">Target Office</label>
              <select
                required
                value={reqOfficeId}
                onChange={(e) => setReqOfficeId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                {offices.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.email})
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium">Subject</label>
              <input
                type="text"
                required
                minLength={3}
                value={reqSubject}
                onChange={(e) => setReqSubject(e.target.value)}
                placeholder="Diagnostic check for failed extraction"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <div>
              <label className="block text-xs font-medium">Requested Scope</label>
              <select
                value={reqScope}
                onChange={(e) =>
                  setReqScope(e.target.value as 'METADATA_ONLY' | 'SPECIFIC_CLIENT')
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="METADATA_ONLY">METADATA_ONLY</option>
                <option value="SPECIFIC_CLIENT">SPECIFIC_CLIENT</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium">Duration (Minutes)</label>
              <input
                type="number"
                min={5}
                max={1440}
                value={reqDuration}
                onChange={(e) => setReqDuration(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            {reqScope === 'SPECIFIC_CLIENT' && (
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Target Client ID</label>
                <input
                  type="text"
                  required
                  value={reqClientId}
                  onChange={(e) => setReqClientId(e.target.value)}
                  placeholder="24-char client ObjectId supplied in ticket"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            )}
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium">Reason</label>
              <textarea
                required
                minLength={5}
                rows={2}
                value={reqReason}
                onChange={(e) => setReqReason(e.target.value)}
                placeholder="Explain exact troubleshooting scope"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
          </div>
          <button
            type="submit"
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Submit Break-Glass Request
          </button>
        </form>

        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Support Requests &amp; Active Grants
          </h2>
          {supportRequests.length === 0 ? (
            <p className="text-sm text-slate-500">No support requests logged yet.</p>
          ) : (
            <div className="space-y-2.5 max-h-80 overflow-y-auto">
              {supportRequests.map((sr) => (
                <div
                  key={sr.id}
                  className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {sr.subject}
                    </span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 font-medium dark:bg-slate-800">
                      {sr.status}
                    </span>
                  </div>
                  <div className="mt-1 text-slate-500">
                    {sr.officeName} · Scope: {sr.accessGrant?.scope || sr.requestedScope} · Logs:{' '}
                    {sr.accessLogsCount}
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleInspectSupport(sr.id)}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Inspect Authorized Metadata
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {inspectionResult && (
            <pre className="max-h-60 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-emerald-300">
              {JSON.stringify(inspectionResult, null, 2)}
            </pre>
          )}
        </div>
      </div>

      {/* Recent Platform Audit Logs */}
      {dashboard && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Recent Platform Audit Activity
          </h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Actor Role</th>
                  <th className="py-2 pr-3">Target</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {dashboard.recentActivity.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2 pr-3 font-medium">{log.action}</td>
                    <td className="py-2 pr-3">{log.actorRole || '-'}</td>
                    <td className="py-2 pr-3">{log.targetType}</td>
                    <td className="py-2 pr-3">{log.status}</td>
                    <td className="py-2 text-slate-500">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
