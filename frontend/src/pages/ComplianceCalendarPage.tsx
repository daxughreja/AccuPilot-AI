import React, { useCallback, useEffect, useState } from 'react';
import { CalendarDays, CheckCircle2, Plus, ShieldCheck } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface CalendarEventItem {
  id: string;
  clientId?: string;
  title: string;
  description?: string;
  category: string;
  dueDate: string;
  priority: string;
  status: string;
  recurrence: string;
  deadlineVerifiedByCa: boolean;
  verificationNotice: string;
}

interface ClientOption {
  id: string;
  businessName: string;
}

export function ComplianceCalendarPage() {
  const { membership, hasPermission } = useAuth();
  const isOwner = membership?.role === 'CA_OWNER';
  const canCreate = membership?.role !== 'CLIENT' && hasPermission('reminders.create');
  const canEdit = membership?.role !== 'CLIENT' && hasPermission('reminders.edit');

  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [viewMode, setViewMode] = useState<'list' | 'month'>('list');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    title: '',
    category: 'GST',
    dueDate: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10),
    priority: 'HIGH',
    clientId: '',
    recurrence: 'NONE',
    createReminder: true,
  });

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      const [evRes, cRes] = await Promise.all([
        apiRequest<{ events: CalendarEventItem[] }>(`/api/v1/calendar/events?${qs.toString()}`),
        membership?.role === 'CLIENT'
          ? Promise.resolve({ clients: [] })
          : apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100').catch(() => ({
              clients: [],
            })),
      ]);
      setEvents(evRes.events);
      setClients(cRes.clients);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load calendar');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, membership]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await apiRequest('/api/v1/calendar/events', {
        method: 'POST',
        body: JSON.stringify({
          title: form.title,
          category: form.category,
          dueDate: new Date(form.dueDate).toISOString(),
          priority: form.priority,
          ...(form.clientId ? { clientId: form.clientId } : {}),
          ...(isOwner ? { recurrence: form.recurrence } : {}),
          createReminder: form.createReminder,
        }),
      });
      setCreateOpen(false);
      setForm((p) => ({ ...p, title: '' }));
      setBanner('Compliance event scheduled (reminder linked if enabled).');
      await loadEvents();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create event');
    }
  };

  const handleMarkComplete = async (id: string) => {
    try {
      await apiRequest(`/api/v1/calendar/events/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'COMPLETED' }),
      });
      await loadEvents();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Update failed');
    }
  };

  const handleVerifyDeadline = async (id: string) => {
    try {
      await apiRequest(`/api/v1/calendar/events/${id}/verify-deadline`, { method: 'POST' });
      setBanner('Deadline marked verified by CA Owner.');
      await loadEvents();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Compliance Calendar
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Configurable office and client compliance events integrated with the durable Phase 4 reminder engine. Deadlines must be verified by the CA.
          </p>
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            Add Compliance Event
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
              viewMode === 'list'
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-300 dark:border-slate-700'
            }`}
          >
            List View
          </button>
          <button
            type="button"
            onClick={() => setViewMode('month')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
              viewMode === 'month'
                ? 'bg-indigo-600 text-white'
                : 'border border-slate-300 dark:border-slate-700'
            }`}
          >
            Calendar Grid View
          </button>
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        >
          <option value="">All Statuses</option>
          <option value="UPCOMING">Upcoming</option>
          <option value="OVERDUE">Overdue</option>
          <option value="COMPLETED">Completed</option>
        </select>
      </div>

      {loading ? (
        <div className="h-44 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : events.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <CalendarDays className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-2 text-sm text-slate-500">No compliance events scheduled.</p>
        </div>
      ) : viewMode === 'month' ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {events.map((ev) => (
            <div
              key={ev.id}
              className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>{new Date(ev.dueDate).toLocaleDateString()}</span>
                <StatusBadge status={ev.status} />
              </div>
              <div className="mt-2 font-semibold text-slate-900 dark:text-white">{ev.title}</div>
              <div className="mt-1 text-xs text-slate-500">
                {ev.category} · {ev.priority}
              </div>
              <div className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">
                {ev.deadlineVerifiedByCa ? 'CA Verified Deadline' : ev.verificationNotice}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          {events.map((ev) => (
            <div
              key={ev.id}
              className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900 dark:text-white">{ev.title}</span>
                  <StatusBadge status={ev.category} />
                  <StatusBadge status={ev.status} />
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  Due: {new Date(ev.dueDate).toLocaleDateString()} · Priority: {ev.priority} ·{' '}
                  {ev.deadlineVerifiedByCa ? 'Verified by CA' : 'Unverified deadline — CA verification required'}
                </div>
              </div>
              <div className="flex gap-2">
                {isOwner && !ev.deadlineVerifiedByCa && (
                  <button
                    type="button"
                    onClick={() => void handleVerifyDeadline(ev.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 px-2.5 py-1 text-xs text-indigo-700 dark:border-indigo-900 dark:text-indigo-300"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" /> Verify Deadline
                  </button>
                )}
                {canEdit && ev.status !== 'COMPLETED' && (
                  <button
                    type="button"
                    onClick={() => void handleMarkComplete(ev.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs text-white"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Complete
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreate}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Add Compliance Deadline
            </h2>
            <div className="mt-4 space-y-3">
              <input
                type="text"
                required
                placeholder="Event title (e.g. GSTR-3B Monthly Filing)"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  {['GST', 'ITR', 'TAX', 'PAYMENT', 'AUDIT', 'CUSTOM'].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  required
                  value={form.dueDate}
                  onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <select
                value={form.clientId}
                onChange={(e) => setForm({ ...form, clientId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                <option value="">Office-wide Event</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.businessName}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={form.createReminder}
                  onChange={(e) => setForm({ ...form, createReminder: e.target.checked })}
                />
                Automatically create linked Phase 4 durable reminder
              </label>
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
                Save Event
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
