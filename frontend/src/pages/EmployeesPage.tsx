import React, { useCallback, useEffect, useState } from 'react';
import {
  ALL_PERMISSIONS,
  PERMISSION_DESCRIPTIONS,
  type PermissionKey,
} from '@accupilot/shared';
import { KeyRound, Plus, Shield, UserCheck, UserX, Users } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface EmployeeRow {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  designation?: string;
  status: string;
  isActive: boolean;
  permissions: PermissionKey[];
  assignedClientIds: string[];
}

interface ClientOption {
  id: string;
  clientName: string;
  businessName: string;
}

export function EmployeesPage() {
  const { membership } = useAuth();
  const isOwner = membership?.role === 'CA_OWNER';

  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteForm, setInviteForm] = useState({
    fullName: '',
    email: '',
    designation: '',
    permissions: ['clients.view', 'documents.view'] as PermissionKey[],
  });

  const [permTarget, setPermTarget] = useState<EmployeeRow | null>(null);
  const [permDraft, setPermDraft] = useState<PermissionKey[]>([]);

  const [assignTarget, setAssignTarget] = useState<EmployeeRow | null>(null);
  const [assignDraft, setAssignDraft] = useState<string[]>([]);

  const [statusConfirm, setStatusConfirm] = useState<EmployeeRow | null>(null);
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [empRes, clientRes] = await Promise.all([
        apiRequest<{ employees: EmployeeRow[] }>('/api/v1/employees'),
        apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100').catch(() => ({
          clients: [],
        })),
      ]);
      setEmployees(empRes.employees);
      setClients(clientRes.clients);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load employees');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await apiRequest<{ employee: EmployeeRow; inviteToken?: string }>(
        '/api/v1/employees/invite',
        {
          method: 'POST',
          body: JSON.stringify(inviteForm),
        },
      );
      setInviteOpen(false);
      setInviteForm({
        fullName: '',
        email: '',
        designation: '',
        permissions: ['clients.view', 'documents.view'],
      });
      setBanner(
        res.inviteToken
          ? `Employee invited! Dev Invite Token: ${res.inviteToken}`
          : 'Employee invitation created.',
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to invite employee');
    } finally {
      setSaving(false);
    }
  };

  const handleSavePermissions = async () => {
    if (!permTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/employees/${permTarget.id}/permissions`, {
        method: 'PATCH',
        body: JSON.stringify({ permissions: permDraft }),
      });
      setPermTarget(null);
      setBanner(`Updated permissions for ${permTarget.fullName}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update permissions');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAssignments = async () => {
    if (!assignTarget) return;
    setSaving(true);
    try {
      await apiRequest(`/api/v1/employees/${assignTarget.id}/assignments`, {
        method: 'PUT',
        body: JSON.stringify({ clientIds: assignDraft }),
      });
      setAssignTarget(null);
      setBanner(`Updated client assignments for ${assignTarget.fullName}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update assignments');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!statusConfirm) return;
    setSaving(true);
    try {
      const nextStatus = statusConfirm.status === 'ACTIVE' ? 'DEACTIVATED' : 'ACTIVE';
      await apiRequest(`/api/v1/employees/${statusConfirm.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      setBanner(
        `${statusConfirm.fullName} is now ${nextStatus}. Existing sessions invalidated.`,
      );
      setStatusConfirm(null);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Status update failed');
    } finally {
      setSaving(false);
    }
  };

  const togglePerm = (perm: PermissionKey) => {
    setPermDraft((prev) =>
      prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm],
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Employees &amp; Access Control
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Configure least-privilege module permissions and assigned clients per staff member.
          </p>
        </div>
        {isOwner && (
          <button
            type="button"
            onClick={() => setInviteOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            Invite Employee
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

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : employees.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <Users className="mx-auto h-10 w-10 text-slate-400" />
          <h3 className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
            No employees yet
          </h3>
          <p className="mt-1 text-xs text-slate-500">
            Invite staff members and assign specific permissions and clients.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-3">Staff Member</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Permissions</th>
                <th className="px-4 py-3">Assigned Clients</th>
                {isOwner && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {employees.map((emp) => (
                <tr key={emp.id}>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900 dark:text-white">{emp.fullName}</div>
                    <div className="text-xs text-slate-500">
                      {emp.email} {emp.designation ? `· ${emp.designation}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={emp.status} />
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                    {emp.permissions.length} granted
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                    {emp.assignedClientIds.length} assigned
                  </td>
                  {isOwner && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setPermTarget(emp);
                            setPermDraft(emp.permissions);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <Shield className="h-3.5 w-3.5" />
                          Permissions
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAssignTarget(emp);
                            setAssignDraft(emp.assignedClientIds);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Clients
                        </button>
                        <button
                          type="button"
                          onClick={() => setStatusConfirm(emp)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          {emp.status === 'ACTIVE' ? (
                            <>
                              <UserX className="h-3.5 w-3.5 text-rose-500" />
                              Deactivate
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-3.5 w-3.5 text-emerald-500" />
                              Activate
                            </>
                          )}
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Invite Modal */}
      {inviteOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleInvite}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Invite Staff Member
            </h2>
            <div className="mt-4 space-y-3">
              <input
                type="text"
                required
                placeholder="Full Name"
                value={inviteForm.fullName}
                onChange={(e) => setInviteForm({ ...inviteForm, fullName: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="email"
                required
                placeholder="Email"
                value={inviteForm.email}
                onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="text"
                placeholder="Designation (e.g., Audit Associate)"
                value={inviteForm.designation}
                onChange={(e) => setInviteForm({ ...inviteForm, designation: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setInviteOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                {saving ? 'Sending...' : 'Create Invite'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Permission Matrix Modal */}
      {permTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Permissions for {permTarget.fullName}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Deny-by-default: client-scoped permissions only apply to explicitly assigned clients.
            </p>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              {ALL_PERMISSIONS.map((perm) => (
                <label
                  key={perm}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-200 p-2.5 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                >
                  <input
                    type="checkbox"
                    checked={permDraft.includes(perm)}
                    onChange={() => togglePerm(perm)}
                    className="mt-0.5 rounded border-slate-300 text-indigo-600"
                  />
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white">{perm}</div>
                    <div className="text-[11px] text-slate-500">
                      {PERMISSION_DESCRIPTIONS[perm]}
                    </div>
                  </div>
                </label>
              ))}
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setPermTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleSavePermissions}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                {saving ? 'Saving...' : 'Save Permissions'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Client Assignments Modal */}
      {assignTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Assigned Clients — {assignTarget.fullName}
            </h2>
            <div className="mt-4 space-y-2">
              {clients.length === 0 ? (
                <p className="text-sm text-slate-500">No clients available in this office yet.</p>
              ) : (
                clients.map((c) => (
                  <label
                    key={c.id}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 p-2.5 dark:border-slate-800"
                  >
                    <input
                      type="checkbox"
                      checked={assignDraft.includes(c.id)}
                      onChange={() =>
                        setAssignDraft((prev) =>
                          prev.includes(c.id)
                            ? prev.filter((id) => id !== c.id)
                            : [...prev, c.id],
                        )
                      }
                    />
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">
                        {c.businessName}
                      </div>
                      <div className="text-xs text-slate-500">{c.clientName}</div>
                    </div>
                  </label>
                ))
              )}
            </div>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setAssignTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleSaveAssignments}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
              >
                {saving ? 'Saving...' : 'Save Assignments'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(statusConfirm)}
        title={
          statusConfirm?.status === 'ACTIVE' ? 'Deactivate Employee?' : 'Activate Employee?'
        }
        description={
          statusConfirm?.status === 'ACTIVE'
            ? `Deactivating ${statusConfirm.fullName} will immediately revoke all active tokens and office access.`
            : `Re-activate ${statusConfirm?.fullName} for this office?`
        }
        confirmLabel={statusConfirm?.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
        variant={statusConfirm?.status === 'ACTIVE' ? 'danger' : 'primary'}
        loading={saving}
        onConfirm={handleToggleStatus}
        onCancel={() => setStatusConfirm(null)}
      />
    </div>
  );
}
