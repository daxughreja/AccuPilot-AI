import React, { useEffect, useState } from 'react';
import { AlertTriangle, Bot, Send } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';

interface AiStatus {
  configured: boolean;
  provider: string;
  message: string;
}

interface AiQueryResponse {
  response: {
    aiGenerated: boolean;
    label: string;
    requiresHumanApproval: boolean;
    provider: string;
    answer: string;
    sources: Array<{ type: string; reference: string }>;
    suggestedNextActions: Array<{
      action: string;
      requiresHumanApproval: boolean;
      reason: string;
    }>;
    disclaimer: string;
  };
}

interface ClientOption {
  id: string;
  businessName: string;
}

export function AiAssistantPage() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [clientId, setClientId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [result, setResult] = useState<AiQueryResponse['response'] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<AiStatus>('/api/v1/ai-assistant/status')
      .then(setStatus)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Unable to check AI status'));
    apiRequest<{ clients: ClientOption[] }>('/api/v1/clients?limit=100')
      .then((res) => setClients(res.clients))
      .catch(() => undefined);
  }, []);

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<AiQueryResponse>('/api/v1/ai-assistant/query', {
        method: 'POST',
        body: JSON.stringify({
          prompt: prompt.trim(),
          ...(clientId ? { clientId } : {}),
        }),
      });
      setResult(res.response);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Query failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
          Scoped AI Assistant
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Strictly scoped to your verified office and assigned clients. AI outputs are suggestions requiring human approval before any action.
        </p>
      </div>

      {status && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            status.configured
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
              : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
          }`}
        >
          <AlertTriangle className="mr-1.5 inline h-4 w-4" />
          {status.message}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}

      <form
        onSubmit={handleAsk}
        className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap gap-3">
          <select
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          >
            <option value="">All Authorized Clients in Office</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.businessName}
              </option>
            ))}
          </select>
        </div>

        <textarea
          rows={3}
          required
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Ask about missing documents, reconciliation mismatches, audit findings, tasks, or compliance deadlines..."
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
        />

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={loading || (status !== null && !status.configured)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            {loading ? 'Analyzing...' : 'Ask Scoped Assistant'}
          </button>
        </div>
      </form>

      {result && (
        <div className="space-y-4 rounded-xl border border-indigo-200 bg-white p-5 shadow-sm dark:border-indigo-900/60 dark:bg-slate-900">
          <div className="flex items-center gap-2 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
            <Bot className="h-4 w-4" />
            <span>{result.label}</span>
          </div>
          <pre className="whitespace-pre-wrap font-sans text-sm text-slate-800 dark:text-slate-200">
            {result.answer}
          </pre>
          {result.sources.length > 0 && (
            <div className="border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800">
              <div className="font-semibold">Referenced Sources:</div>
              <ul className="mt-1 list-disc pl-4">
                {result.sources.map((s, idx) => (
                  <li key={idx}>
                    {s.type}: {s.reference}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="text-[11px] text-slate-400">{result.disclaimer}</div>
        </div>
      )}
    </div>
  );
}
