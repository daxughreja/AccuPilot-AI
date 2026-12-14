import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, LifeBuoy, ShieldOff, XCircle } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';

interface SupportItem {
  id: string;
  initiatedBy: 'OFFICE' | 'SUPER_ADMIN';
  subject: string;
  description: string;
  reason: string | null;
  requestedScope: 'NONE' | 'METADATA_ONLY' | 'SPECIFIC_CLIENT';
  requestedDurationMinutes: number;
  requestedClientId: string | null;
  status: 'OPEN' | 'ACCESS_GRANTED' | 'DENIED' | 'RESOLVED' | 'CLOSED';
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

interface ClientSummary {
  id: string;
  clientName: string;
  businessName: string;
}

export function SupportRequestsPage() {
  const [items, setItems] = useState<SupportItem[]>([]);
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [requestedScope, setRequestedScope] = useState<'METADATA_ONLY' | 'SPECIFIC_CLIENT'>(
    'METADATA_ONLY',
  );
  const [requestedDurationMinutes, setRequestedDurationMinutes] = useState(60);
  const [requestedClientId, setRequestedClientId] = useState('');

  const [approveDurationMap, setApproveDurationMap] = useState<Record<string, number>>({});

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [supRes, cliRes] = await Promise.all([
        apiRequest<{ items: SupportItem[] }>('/api/v1/support-requests'),
        apiRequest<{ clients: ClientSummary[] }>('/api/v1/clients?limit=50'),
      ]);
      setItems(supRes.items);
      setClients(cliRes.clients);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load support requests');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      await apiRequest('/api/v1/support-requests', {
        method: 'POST',
        body: JSON.stringify({
          subject,
          description,
          requestedScope,
          requestedDurationMinutes: Number(requestedDurationMinutes),
          ...(requestedScope === 'SPECIFIC_CLIENT' && requestedClientId
            ? { requestedClientId }
            : {}),
        }),
      });
      setSubject('');
      setDescription('');
      setMessage('Support request created.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create support ticket');
    }
  };

  const handleApprove = async (item: SupportItem) => {
    setError('');
    setMessage('');
    const scope =
      item.requestedScope === 'SPECIFIC_CLIENT' ? 'SPECIFIC_CLIENT' : 'METADATA_ONLY';
    const durationMinutes =
      approveDurationMap[item.id] ?? item.requestedDurationMinutes ?? 60;
    try {
      await apiRequest(`/api/v1/support-requests/${item.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          scope,
          durationMinutes,
          ...(scope === 'SPECIFIC_CLIENT' && item.requestedClientId
            ? { targetClientId: item.requestedClientId }
            : {}),
        }),
      });
      setMessage('Support access grant approved for limited duration.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to approve support request');
    }
  };

  const handleDeny = async (id: string) => {
    setError('');
    setMessage('');
    try {
      await apiRequest(`/api/v1/support-requests/${id}/deny`, { method: 'POST' });
      setMessage('Support access request denied.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to deny support request');
    }
  };

  const handleRevoke = async (id: string) => {
    setError('');
    setMessage('');
    try {
      await apiRequest(`/api/v1/support-requests/${id}/revoke`, { method: 'POST' });
      setMessage('Support access grant immediately revoked.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke support access');
    }
  };

  if (loading && items.length === 0) {
    return <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
          Support &amp; Break-Glass Access Governance
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Explicitly approve, limit, audit, or immediately revoke temporary platform support access. Super Admins cannot inspect any office metadata without your approval.
        </p>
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

      <div className="grid gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleCreateTicket}
          className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
            <LifeBuoy className="h-4 w-4 text-indigo-500" />
            New Office Support Request
          </div>
          <div>
            <label className="block text-xs font-medium">Subject</label>
            <input
              type="text"
              required
              minLength={3}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
            />
          </div>
          <div>
            <label className="block text-xs font-medium">Description</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-medium">Scope</label>
              <select
                value={requestedScope}
                onChange={(e) =>
                  setRequestedScope(e.target.value as 'METADATA_ONLY' | 'SPECIFIC_CLIENT')
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="METADATA_ONLY">METADATA_ONLY</option>
                <option value="SPECIFIC_CLIENT">SPECIFIC_CLIENT</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium">Max Minutes</label>
              <input
                type="number"
                min={5}
                max={1440}
                value={requestedDurationMinutes}
                onChange={(e) => setRequestedDurationMinutes(Number(e.target.value))}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
          </div>
          {requestedScope === 'SPECIFIC_CLIENT' && (
            <div>
              <label className="block text-xs font-medium">Client</label>
              <select
                required
                value={requestedClientId}
                onChange={(e) => setRequestedClientId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="">Select client...</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.clientName} ({c.businessName})
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            type="submit"
            className="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Submit Support Ticket
          </button>
        </form>

        <div className="lg:col-span-2 space-y-3 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Support Tickets &amp; Break-Glass Access Grants
          </h2>
          {items.length === 0 ? (
            <p className="text-sm text-slate-500">No support requests found for this office.</p>
          ) : (
            <div className="space-y-3">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border border-slate-200 p-4 dark:border-slate-800"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-xs font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
                        {item.initiatedBy === 'SUPER_ADMIN'
                          ? 'Super Admin Access Request'
                          : 'Office Ticket'}
                      </span>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        {item.subject}
                      </h3>
                    </div>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium dark:bg-slate-800">
                      {item.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    {item.reason || item.description}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-500">
                    <span>Scope: {item.accessGrant?.scope || item.requestedScope}</span>
                    <span>Duration: {item.requestedDurationMinutes} min</span>
                    <span>Access inspections logged: {item.accessLogsCount}</span>
                    {item.accessGrant?.expiresAt && (
                      <span>Expires: {new Date(item.accessGrant.expiresAt).toLocaleString()}</span>
                    )}
                  </div>

                  {item.status === 'OPEN' && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <input
                        type="number"
                        min={5}
                        max={1440}
                        value={approveDurationMap[item.id] ?? item.requestedDurationMinutes}
                        onChange={(e) =>
                          setApproveDurationMap({
                            ...approveDurationMap,
                            [item.id]: Number(e.target.value),
                          })
                        }
                        className="w-24 rounded border border-slate-300 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                        title="Approved duration (minutes)"
                      />
                      <button
                        type="button"
                        onClick={() => void handleApprove(item)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Approve Scoped Access
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeny(item.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Deny
                      </button>
                    </div>
                  )}

                  {item.status === 'ACCESS_GRANTED' && (
                    <div className="mt-3">
                      <button
                        type="button"
                        onClick={() => void handleRevoke(item.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                      >
                        <ShieldOff className="h-3.5 w-3.5" />
                        Revoke Access Immediately
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
