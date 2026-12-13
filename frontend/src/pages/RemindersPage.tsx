import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Check, Pause, Play, Plus, Send } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface ReminderItem {
  id: string;
  title: string;
  message: string;
  category: string;
  channels: string[];
  recurrence: string;
  status: string;
  nextRunAt: string;
}

interface NotificationItem {
  id: string;
  title: string;
  message: string;
  deliveryStatus: string;
  acknowledgedAt?: string;
  createdAt: string;
}

interface DeliveryLogItem {
  id: string;
  channel: string;
  title: string;
  deliveryStatus: string;
  providerName: string;
  failureReason?: string;
  createdAt: string;
}

export function RemindersPage() {
  const { hasPermission, membership } = useAuth();
  const [tab, setTab] = useState<'inbox' | 'reminders' | 'logs'>('inbox');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [logs, setLogs] = useState<DeliveryLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    title: '',
    message: '',
    category: 'GST_DEADLINE',
    recurrence: 'NONE',
    channels: ['IN_APP', 'EMAIL'],
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [inboxRes, remRes, logsRes] = await Promise.all([
        apiRequest<{ notifications: NotificationItem[] }>('/api/v1/notifications'),
        membership?.role === 'CLIENT' || hasPermission('reminders.view')
          ? apiRequest<{ reminders: ReminderItem[] }>('/api/v1/reminders')
          : Promise.resolve({ reminders: [] }),
        membership?.role !== 'CLIENT' && hasPermission('reminders.view')
          ? apiRequest<{ logs: DeliveryLogItem[] }>('/api/v1/reminders/delivery-logs')
          : Promise.resolve({ logs: [] }),
      ]);
      setNotifications(inboxRes.notifications);
      setReminders(remRes.reminders);
      setLogs(logsRes.logs);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load reminders');
    } finally {
      setLoading(false);
    }
  }, [hasPermission, membership]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleAck = async (id: string) => {
    try {
      await apiRequest(`/api/v1/notifications/${id}/acknowledge`, { method: 'POST' });
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Acknowledge failed');
    }
  };

  const handleCreateReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/v1/reminders', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          recipientScope: 'EMPLOYEE',
          nextRunAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        }),
      });
      setCreateOpen(false);
      setForm({
        title: '',
        message: '',
        category: 'GST_DEADLINE',
        recurrence: 'NONE',
        channels: ['IN_APP', 'EMAIL'],
      });
      setBanner('Durable reminder scheduled.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Create reminder failed');
    }
  };

  const handlePauseResume = async (rem: ReminderItem) => {
    try {
      const action = rem.status === 'ACTIVE' ? 'pause' : 'resume';
      await apiRequest(`/api/v1/reminders/${rem.id}/${action}`, { method: 'POST' });
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed');
    }
  };

  const handleSendNow = async (rem: ReminderItem) => {
    try {
      const res = await apiRequest<{ duplicate: boolean; notificationsCreated: number }>(
        `/api/v1/reminders/${rem.id}/send-now`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      setBanner(
        res.duplicate
          ? 'Already dispatched for this scheduled occurrence (idempotency guard).'
          : `Dispatched ${res.notificationsCreated} notification(s).`,
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Send failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Reminders &amp; Notifications
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Database-backed durable scheduler with idempotency and honest provider delivery states.
          </p>
        </div>
        {hasPermission('reminders.create') && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            Schedule Reminder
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

      <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setTab('inbox')}
          className={`border-b-2 px-4 py-2 text-sm font-medium ${
            tab === 'inbox' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-500'
          }`}
        >
          In-App Inbox ({notifications.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('reminders')}
          className={`border-b-2 px-4 py-2 text-sm font-medium ${
            tab === 'reminders' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-500'
          }`}
        >
          Scheduled Reminders ({reminders.length})
        </button>
        {membership?.role !== 'CLIENT' && (
          <button
            type="button"
            onClick={() => setTab('logs')}
            className={`border-b-2 px-4 py-2 text-sm font-medium ${
              tab === 'logs' ? 'border-indigo-600 text-indigo-600' : 'border-transparent text-slate-500'
            }`}
          >
            Delivery Logs ({logs.length})
          </button>
        )}
      </div>

      {loading ? (
        <div className="h-44 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : tab === 'inbox' ? (
        notifications.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
            <Bell className="mx-auto h-8 w-8 text-slate-400" />
            <p className="mt-2 text-sm text-slate-500">No notifications yet.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {notifications.map((n) => (
              <div
                key={n.id}
                className="flex items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{n.title}</span>
                    <StatusBadge status={n.deliveryStatus} />
                  </div>
                  <p className="mt-1 text-xs text-slate-500">{n.message}</p>
                </div>
                {n.deliveryStatus !== 'ACKNOWLEDGED' && (
                  <button
                    type="button"
                    onClick={() => void handleAck(n.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Acknowledge
                  </button>
                )}
              </div>
            ))}
          </div>
        )
      ) : tab === 'reminders' ? (
        <div className="space-y-3">
          {reminders.map((r) => (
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
                  {r.category} · {r.recurrence} · Next run: {new Date(r.nextRunAt).toLocaleString()}
                </div>
              </div>
              <div className="flex gap-2">
                {hasPermission('reminders.edit') && (
                  <button
                    type="button"
                    onClick={() => void handlePauseResume(r)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs dark:border-slate-700"
                  >
                    {r.status === 'ACTIVE' ? (
                      <>
                        <Pause className="h-3.5 w-3.5" /> Pause
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5" /> Resume
                      </>
                    )}
                  </button>
                )}
                {hasPermission('reminders.send') && (
                  <button
                    type="button"
                    onClick={() => void handleSendNow(r)}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Run Now
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-3">Channel</th>
                <th className="px-4 py-3">Title</th>
                <th className="px-4 py-3">Provider</th>
                <th className="px-4 py-3">Delivery Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-2.5 text-xs font-medium">{l.channel}</td>
                  <td className="px-4 py-2.5 text-xs">{l.title}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">{l.providerName}</td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={l.deliveryStatus} />
                    {l.failureReason && (
                      <div className="mt-0.5 text-[11px] text-slate-400">{l.failureReason}</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreateReminder}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Schedule Reminder
            </h2>
            <div className="mt-4 space-y-3">
              <input
                type="text"
                required
                placeholder="Reminder Title"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <textarea
                required
                rows={2}
                placeholder="Message"
                value={form.message}
                onChange={(e) => setForm({ ...form, message: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                <option value="GST_DEADLINE">GST_DEADLINE</option>
                <option value="ITR_DEADLINE">ITR_DEADLINE</option>
                <option value="MISSING_DOCUMENTS">MISSING_DOCUMENTS</option>
                <option value="AUDIT_TASK">AUDIT_TASK</option>
                <option value="CUSTOM">CUSTOM</option>
              </select>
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
                Schedule
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
