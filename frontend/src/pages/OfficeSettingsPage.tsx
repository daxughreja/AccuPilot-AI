import React, { useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../api/client.ts';
import { useAuth } from '../context/AuthContext.tsx';

interface OfficeProfile {
  name: string;
  caName: string;
  email: string;
  phone?: string;
  address?: string;
  financialYear: string;
  timezone: string;
  settings: {
    aiExternalEnabled: boolean;
    requireTwoStepAuditApproval: boolean;
  };
  notificationPreferences: {
    emailEnabled: boolean;
    inAppEnabled: boolean;
    smsEnabled: boolean;
    whatsappEnabled: boolean;
  };
}

interface OfficeSubscriptionState {
  subscription: {
    plan: string;
    status: string;
    limits: {
      maxUsers: number;
      maxClients: number;
      maxStorageMb: number;
      maxAiJobsPerMonth: number;
      aiAuditEnabled: boolean;
    };
    trialEndsAt: string | null;
    currentPeriodEndsAt: string | null;
    gracePeriodEndsAt: string | null;
    paymentAdapterStatus: string;
  };
  usage: {
    usersCount: number;
    clientsCount: number;
    storageMb: number;
    aiJobsThisMonth: number;
  };
  isWritable: boolean;
  inGracePeriod: boolean;
  blockReason: string | null;
}

export function OfficeSettingsPage() {
  const { refreshMe } = useAuth();
  const [profile, setProfile] = useState<OfficeProfile | null>(null);
  const [subState, setSubState] = useState<OfficeSubscriptionState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      apiRequest<{ office: OfficeProfile }>('/api/v1/office/profile'),
      apiRequest<OfficeSubscriptionState>('/api/v1/office/subscription').catch(() => null),
    ])
      .then(([profRes, subRes]) => {
        setProfile(profRes.office);
        setSubState(subRes);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load settings'))
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const res = await apiRequest<{ office: OfficeProfile }>('/api/v1/office/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          name: profile.name,
          caName: profile.caName,
          phone: profile.phone,
          address: profile.address,
          financialYear: profile.financialYear,
          timezone: profile.timezone,
          settings: {
            aiExternalEnabled: profile.settings.aiExternalEnabled,
            requireTwoStepAuditApproval: profile.settings.requireTwoStepAuditApproval,
          },
          notificationPreferences: profile.notificationPreferences,
        }),
      });
      setProfile(res.office);
      await refreshMe();
      setMessage('Office settings saved.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  if (loading || !profile) {
    return <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />;
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Office Settings</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Manage your private CA office profile, financial year, timezone, and notification rules.
        </p>
      </div>

      {message && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}

      <form
        onSubmit={handleSave}
        className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              Office Name
            </label>
            <input
              type="text"
              required
              value={profile.name}
              onChange={(e) => setProfile({ ...profile, name: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              CA Owner Name
            </label>
            <input
              type="text"
              required
              value={profile.caName}
              onChange={(e) => setProfile({ ...profile, caName: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              Financial Year
            </label>
            <input
              type="text"
              required
              value={profile.financialYear}
              onChange={(e) => setProfile({ ...profile, financialYear: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              Timezone
            </label>
            <input
              type="text"
              required
              value={profile.timezone}
              onChange={(e) => setProfile({ ...profile, timezone: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              Phone
            </label>
            <input
              type="text"
              value={profile.phone || ''}
              onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
              Office Email (read-only)
            </label>
            <input
              type="email"
              disabled
              value={profile.email}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-800/40"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-slate-700 dark:text-slate-300">
            Office Address
          </label>
          <textarea
            rows={2}
            value={profile.address || ''}
            onChange={(e) => setProfile({ ...profile, address: e.target.value })}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>

        <div className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Governance &amp; Notification Preferences
          </h2>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={profile.settings.aiExternalEnabled}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  settings: {
                    ...profile.settings,
                    aiExternalEnabled: e.target.checked,
                  },
                })
              }
            />
            Allow external AI providers (requires server-side API key configuration)
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={profile.settings.requireTwoStepAuditApproval}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  settings: {
                    ...profile.settings,
                    requireTwoStepAuditApproval: e.target.checked,
                  },
                })
              }
            />
            Require explicit CA sign-off before finalizing audit working papers
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={profile.notificationPreferences.emailEnabled}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  notificationPreferences: {
                    ...profile.notificationPreferences,
                    emailEnabled: e.target.checked,
                  },
                })
              }
            />
            Enable email notifications (when email adapter is configured)
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={profile.notificationPreferences.inAppEnabled}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  notificationPreferences: {
                    ...profile.notificationPreferences,
                    inAppEnabled: e.target.checked,
                  },
                })
              }
            />
            Enable in-app notifications
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save Office Settings'}
          </button>
        </div>
      </form>

      {subState && (
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Subscription Plan &amp; Resource Quotas
              </h2>
              <p className="text-xs text-slate-500">
                Plan: <strong>{subState.subscription.plan}</strong> · Status:{' '}
                <strong>{subState.subscription.status}</strong>
                {subState.inGracePeriod ? ' (Grace Period Active)' : ''}
              </p>
            </div>
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium dark:bg-slate-800">
              {subState.isWritable ? 'Writable' : 'Read-Only'}
            </span>
          </div>

          {!subState.isWritable && subState.blockReason && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
              {subState.blockReason}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="text-slate-500">Office Users</div>
              <div className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                {subState.usage.usersCount} / {subState.subscription.limits.maxUsers}
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="text-slate-500">Active Clients</div>
              <div className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                {subState.usage.clientsCount} / {subState.subscription.limits.maxClients}
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="text-slate-500">Storage Used</div>
              <div className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                {subState.usage.storageMb} / {subState.subscription.limits.maxStorageMb} MB
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="text-slate-500">AI Jobs (This Month)</div>
              <div className="mt-1 text-base font-bold text-slate-900 dark:text-white">
                {subState.usage.aiJobsThisMonth} / {subState.subscription.limits.maxAiJobsPerMonth}
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-500">
            Payment gateway status: <strong>{subState.subscription.paymentAdapterStatus}</strong>. Plan changes and renewals are coordinated via platform administration.
          </p>
        </div>
      )}
    </div>
  );
}
