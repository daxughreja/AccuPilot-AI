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

export function OfficeSettingsPage() {
  const { refreshMe } = useAuth();
  const [profile, setProfile] = useState<OfficeProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<{ office: OfficeProfile }>('/api/v1/office/profile')
      .then((res) => setProfile(res.office))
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
    </div>
  );
}
