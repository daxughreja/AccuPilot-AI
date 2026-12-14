import React, { useCallback, useEffect, useState } from 'react';
import { Calculator, Download, Plus, ShieldCheck } from 'lucide-react';
import { ApiError, apiRequest, downloadProtectedFile } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface ItrLineItem {
  itemKey: string;
  category: string;
  description: string;
  amount: number;
  sourceDocument: string;
  sourceReference?: string;
  verified: boolean;
}

interface ItrWorkspace {
  _id: string;
  clientId: string;
  financialYear: string;
  assessmentYear: string;
  itrFormType: string;
  regime: 'NEW' | 'OLD';
  status: string;
  incomeItems: ItrLineItem[];
  deductionItems: ItrLineItem[];
  missingItems: string[];
  draftCalculation: {
    grossTotalIncome: number;
    totalDeductions: number;
    taxableIncome: number;
    estimatedTaxBeforeCredits: number;
    totalTaxesPaid: number;
    netPayableOrRefund: number;
    explanations: string[];
    disclaimer: string;
  };
}

interface ClientOption {
  id: string;
  businessName: string;
}

export function ItrAssistantPage() {
  const { membership, hasPermission } = useAuth();
  const isOwner = membership?.role === 'CA_OWNER';
  const canEdit = hasPermission('audit.review') || hasPermission('clients.edit');

  const [workspaces, setWorkspaces] = useState<ItrWorkspace[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [selected, setSelected] = useState<ItrWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({
    clientId: '',
    financialYear: '2025-26',
    assessmentYear: '2026-27',
    itrFormType: 'ITR-1',
    regime: 'NEW' as 'NEW' | 'OLD',
  });

  const [addItemOpen, setAddItemOpen] = useState<'income' | 'deduction' | null>(null);
  const [itemDraft, setItemDraft] = useState({
    category: 'Salary / Income',
    description: '',
    amount: '',
    sourceDocument: '',
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [wsRes, cRes] = await Promise.all([
        apiRequest<{ workspaces: ItrWorkspace[] }>('/api/v1/itr/workspaces'),
        apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100').catch(() => ({
          clients: [],
        })),
      ]);
      setWorkspaces(wsRes.workspaces);
      setClients(cRes.clients);
      if (cRes.clients.length > 0) {
        setForm((p) => ({ ...p, clientId: p.clientId || cRes.clients[0].id }));
      }
      if (wsRes.workspaces.length > 0 && !selected) {
        setSelected(wsRes.workspaces[0]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load ITR workspaces');
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiRequest<{ workspace: ItrWorkspace }>('/api/v1/itr/workspaces', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      setCreateOpen(false);
      setSelected(res.workspace);
      setBanner('ITR preparation workspace created.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create ITR workspace');
    }
  };

  const handleAddLineItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !addItemOpen) return;
    const amt = Number(itemDraft.amount);
    if (Number.isNaN(amt) || amt < 0) return;

    const newItem: ItrLineItem = {
      itemKey: `manual-${Date.now()}`,
      category: itemDraft.category,
      description: itemDraft.description,
      amount: amt,
      sourceDocument: itemDraft.sourceDocument,
      verified: true,
    };

    try {
      const payload =
        addItemOpen === 'income'
          ? { incomeItems: [...selected.incomeItems, newItem] }
          : { deductionItems: [...selected.deductionItems, newItem] };
      const res = await apiRequest<{ workspace: ItrWorkspace }>(
        `/api/v1/itr/workspaces/${selected._id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ ...payload, correctionNote: `Added ${addItemOpen} item` }),
        },
      );
      setSelected(res.workspace);
      setAddItemOpen(null);
      setItemDraft({ category: 'Salary / Income', description: '', amount: '', sourceDocument: '' });
      setBanner('ITR summary updated and recalculated.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Update failed');
    }
  };

  const handleCaVerify = async () => {
    if (!selected) return;
    try {
      const res = await apiRequest<{ workspace: ItrWorkspace }>(
        `/api/v1/itr/workspaces/${selected._id}/verify`,
        { method: 'POST' },
      );
      setSelected(res.workspace);
      setBanner('ITR summary verified by CA Owner (draft only; no automatic filing).');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">ITR Assistant</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Organize income, deductions, missing documents, and draft summaries with source references. Never auto-files returns.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            New ITR Workspace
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
        <div className="h-44 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : workspaces.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <Calculator className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-2 text-sm text-slate-500">No ITR workspaces yet.</p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-2">
            {workspaces.map((ws) => (
              <button
                key={ws._id}
                type="button"
                onClick={() => setSelected(ws)}
                className={`w-full rounded-xl border p-3.5 text-left transition ${
                  selected?._id === ws._id
                    ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                    : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">
                    {ws.itrFormType} · AY {ws.assessmentYear}
                  </span>
                  <StatusBadge status={ws.status} />
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  Regime: {ws.regime} · Taxable: ₹{ws.draftCalculation.taxableIncome.toLocaleString()}
                </div>
              </button>
            ))}
          </div>

          {selected && (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    {selected.itrFormType} ({selected.regime} Regime) — AY {selected.assessmentYear}
                  </h2>
                  <StatusBadge status={selected.status} />
                </div>
                <div className="flex flex-wrap gap-2">
                  {(isOwner || hasPermission('reports.export')) && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void downloadProtectedFile(
                            `/api/v1/itr/workspaces/${selected._id}/export?format=xlsx`,
                            `itr-${selected._id}.xlsx`,
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700"
                      >
                        <Download className="h-3.5 w-3.5" /> Excel
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void downloadProtectedFile(
                            `/api/v1/itr/workspaces/${selected._id}/export?format=pdf`,
                            `itr-${selected._id}.pdf`,
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs dark:border-slate-700"
                      >
                        <Download className="h-3.5 w-3.5" /> PDF
                      </button>
                    </>
                  )}
                  {isOwner && selected.status !== 'CA_VERIFIED' && (
                    <button
                      type="button"
                      onClick={() => void handleCaVerify()}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-xs font-medium text-white"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" /> CA Verify Draft
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                {selected.draftCalculation.disclaimer}
              </div>

              {selected.missingItems.length > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-800">
                  <div className="font-semibold">Missing Information / Documents:</div>
                  <ul className="mt-1 list-disc pl-4">
                    {selected.missingItems.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Gross Total Income</div>
                  <div className="mt-1 text-lg font-bold">
                    ₹{selected.draftCalculation.grossTotalIncome.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Total Deductions</div>
                  <div className="mt-1 text-lg font-bold">
                    ₹{selected.draftCalculation.totalDeductions.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Draft Taxable Income</div>
                  <div className="mt-1 text-lg font-bold">
                    ₹{selected.draftCalculation.taxableIncome.toLocaleString()}
                  </div>
                </div>
              </div>

              {canEdit && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setItemDraft({ category: 'Salary / Business', description: '', amount: '', sourceDocument: '' });
                      setAddItemOpen('income');
                    }}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700"
                  >
                    + Add Income Source
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setItemDraft({ category: '80C / Chapter VI-A', description: '', amount: '', sourceDocument: '' });
                      setAddItemOpen('deduction');
                    }}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium dark:border-slate-700"
                  >
                    + Add Deduction
                  </button>
                </div>
              )}

              <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                <div className="font-semibold uppercase text-slate-500">Calculation Explanations</div>
                {selected.draftCalculation.explanations.map((line, i) => (
                  <div key={i}>• {line}</div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleCreate}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Create ITR Workspace
            </h2>
            <div className="mt-4 space-y-3">
              <select
                required
                value={form.clientId}
                onChange={(e) => setForm({ ...form, clientId: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.businessName}
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={form.itrFormType}
                  onChange={(e) => setForm({ ...form, itrFormType: e.target.value })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  {['ITR-1', 'ITR-2', 'ITR-3', 'ITR-4', 'ITR-5', 'ITR-6'].map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <select
                  value={form.regime}
                  onChange={(e) => setForm({ ...form, regime: e.target.value as 'NEW' | 'OLD' })}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  <option value="NEW">NEW Regime</option>
                  <option value="OLD">OLD Regime</option>
                </select>
              </div>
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
                Create Workspace
              </button>
            </div>
          </form>
        </div>
      )}

      {addItemOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleAddLineItem}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Add {addItemOpen === 'income' ? 'Income Source' : 'Deduction'}
            </h3>
            <div className="mt-4 space-y-3">
              <input
                type="text"
                required
                placeholder="Category"
                value={itemDraft.category}
                onChange={(e) => setItemDraft({ ...itemDraft, category: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="text"
                required
                placeholder="Description"
                value={itemDraft.description}
                onChange={(e) => setItemDraft({ ...itemDraft, description: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="number"
                required
                min={0}
                placeholder="Amount"
                value={itemDraft.amount}
                onChange={(e) => setItemDraft({ ...itemDraft, amount: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <input
                type="text"
                required
                placeholder="Source Document Reference (e.g. Form 16 Part B)"
                value={itemDraft.sourceDocument}
                onChange={(e) => setItemDraft({ ...itemDraft, sourceDocument: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setAddItemOpen(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
              >
                Save &amp; Recalculate
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
