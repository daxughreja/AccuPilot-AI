import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, Building2, FileText, ShieldAlert, Users } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface DashboardData {
  metrics: {
    activeClients: number;
    archivedClients: number;
    activeEmployees: number;
    invitedEmployees: number;
    documentsCount: number;
  };
  subscription: {
    plan: string;
    status: string;
    limits: {
      maxUsers: number;
      maxClients: number;
      maxStorageMb: number;
      maxAiJobsPerMonth: number;
    };
  } | null;
  recentActivity: Array<{
    id: string;
    action: string;
    targetType: string;
    targetId?: string;
    status: string;
    actorRole?: string;
    createdAt: string;
  }>;
}

export function DashboardPage() {
  const { office, membership, hasPermission } = useAuth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    apiRequest<DashboardData>('/api/v1/office/dashboard')
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Failed to load dashboard');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-56 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="h-28 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
        {error}
      </div>
    );
  }

  const metrics = data?.metrics;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {office?.name || 'Office Overview'}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Real-time private workspace metrics scoped to your verified office &amp; assignments.
          </p>
        </div>
        {data?.subscription && (
          <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-900">
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              Plan: {data.subscription.plan}
            </span>
            <StatusBadge status={data.subscription.status} />
          </div>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-500">
              {membership?.role === 'EMPLOYEE' ? 'Assigned Clients' : 'Active Clients'}
            </span>
            <Building2 className="h-4 w-4 text-indigo-600" />
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900 dark:text-white">
            {metrics?.activeClients ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {metrics?.archivedClients ?? 0} archived
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Active Staff
            </span>
            <Users className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900 dark:text-white">
            {metrics?.activeEmployees ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {metrics?.invitedEmployees ?? 0} pending invite
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Private Documents
            </span>
            <FileText className="h-4 w-4 text-amber-600" />
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900 dark:text-white">
            {metrics?.documentsCount ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500">Encrypted &amp; access-gated</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-500">
              Audit Readiness
            </span>
            <ShieldAlert className="h-4 w-4 text-indigo-600" />
          </div>
          <div className="mt-2 text-sm font-semibold text-slate-900 dark:text-white">
            CA Review Required
          </div>
          <p className="mt-1 text-xs text-slate-500">
            AI Audit Engine schedules in Phase 6; qualified CA sign-off remains mandatory.
          </p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
              <Activity className="h-4 w-4 text-indigo-600" />
              Recent Office Audit Trail
            </h2>
          </div>

          {data?.recentActivity.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No recorded activity yet.</p>
          ) : (
            <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {data?.recentActivity.map((item) => (
                <div key={item.id} className="flex items-center justify-between py-2.5 text-sm">
                  <div>
                    <span className="font-medium text-slate-900 dark:text-white">
                      {item.action}
                    </span>
                    <span className="ml-2 text-xs text-slate-500">
                      {item.targetType} · {item.actorRole || 'SYSTEM'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={item.status} />
                    <span className="text-xs text-slate-400">
                      {new Date(item.createdAt).toLocaleString()}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">Quick Actions</h2>
          <div className="mt-4 space-y-2.5">
            {hasPermission('clients.view') && (
              <Link
                to="/clients"
                className="block rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Manage Clients &amp; Assignments
              </Link>
            )}
            {(membership?.role === 'CA_OWNER' || hasPermission('employees.view')) && (
              <Link
                to="/employees"
                className="block rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Staff Permissions &amp; Invites
              </Link>
            )}
            {(membership?.role === 'CA_OWNER' || hasPermission('settings.manage')) && (
              <Link
                to="/settings"
                className="block rounded-lg border border-slate-200 px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Configure Office Profile
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
