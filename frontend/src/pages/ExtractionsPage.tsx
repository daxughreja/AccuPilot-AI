import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Cpu, Edit3, FileSearch } from 'lucide-react';
import { ApiError, apiRequest } from '../api/client.ts';
import { StatusBadge } from '../components/StatusBadge.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface ExtractedField {
  fieldKey: string;
  label: string;
  value: string | number | null;
  sourceDocument: string;
  sourceReference?: string | null;
  confidence: number;
  verificationStatus: string;
}

interface CorrectionEntry {
  fieldKey: string;
  previousValue: string | number | null;
  newValue: string | number | null;
  action: 'VERIFIED' | 'CORRECTED';
  correctedByRole: string;
  note?: string;
  timestamp: string;
}

interface ExtractionItem {
  id: string;
  clientId: string;
  documentId: string;
  documentVersion: number;
  originalFileName: string;
  documentType: string;
  engineUsed: string;
  ocrAvailable: boolean;
  processingStatus: string;
  overallConfidence: number;
  warnings: string[];
  extractedFields: ExtractedField[];
  tabularRows: Array<Record<string, unknown>>;
  correctionHistory: CorrectionEntry[];
  verificationSummary: {
    totalFields: number;
    verifiedCount: number;
    correctedCount: number;
    needsReviewCount: number;
  };
  createdAt: string;
}

interface Capabilities {
  serviceReachable: boolean;
  health?: {
    ocr_available: boolean;
    tesseract_version: string | null;
    ocr_reason?: string | null;
  };
  error?: string;
}

interface DocumentOption {
  id: string;
  originalFileName: string;
  financialYear: string;
  category: string;
}

export function ExtractionsPage() {
  const { hasPermission } = useAuth();
  const canReview = hasPermission('audit.review') || hasPermission('documents.upload');

  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [extractions, setExtractions] = useState<ExtractionItem[]>([]);
  const [documents, setDocuments] = useState<DocumentOption[]>([]);
  const [selectedDocId, setSelectedDocId] = useState('');
  const [active, setActive] = useState<ExtractionItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const [editField, setEditField] = useState<ExtractedField | null>(null);
  const [editValue, setEditValue] = useState('');
  const [editNote, setEditNote] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [caps, extRes, docRes] = await Promise.all([
        apiRequest<Capabilities>('/api/v1/extractions/capabilities'),
        apiRequest<{ extractions: ExtractionItem[] }>('/api/v1/extractions'),
        apiRequest<{ documents: DocumentOption[] }>('/api/v1/documents?limit=100'),
      ]);
      setCapabilities(caps);
      setExtractions(extRes.extractions);
      setDocuments(docRes.documents);
      if (docRes.documents.length > 0 && !selectedDocId) {
        setSelectedDocId(docRes.documents[0].id);
      }
      if (extRes.extractions.length > 0) {
        setActive((prev) =>
          prev
            ? extRes.extractions.find((e) => e.id === prev.id) || extRes.extractions[0]
            : extRes.extractions[0],
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load extractions');
    } finally {
      setLoading(false);
    }
  }, [selectedDocId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleProcess = async () => {
    if (!selectedDocId) return;
    setProcessing(true);
    setError('');
    setBanner('');
    try {
      const res = await apiRequest<{ extraction: ExtractionItem }>(
        `/api/v1/extractions/documents/${selectedDocId}/process`,
        { method: 'POST' },
      );
      setActive(res.extraction);
      setBanner(`Processed ${res.extraction.originalFileName} using ${res.extraction.engineUsed}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Processing failed');
    } finally {
      setProcessing(false);
    }
  };

  const handleVerifyField = async (field: ExtractedField) => {
    if (!active) return;
    try {
      const res = await apiRequest<{ extraction: ExtractionItem }>(
        `/api/v1/extractions/${active.id}/fields`,
        {
          method: 'PATCH',
          body: JSON.stringify({ fieldKey: field.fieldKey, action: 'VERIFIED' }),
        },
      );
      setActive(res.extraction);
      setBanner(`Confirmed ${field.label}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed');
    }
  };

  const handleSaveCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active || !editField) return;
    try {
      const numVal = Number(editValue);
      const parsedVal =
        editValue.trim() !== '' && !Number.isNaN(numVal) && typeof editField.value === 'number'
          ? numVal
          : editValue;

      const res = await apiRequest<{ extraction: ExtractionItem }>(
        `/api/v1/extractions/${active.id}/fields`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            fieldKey: editField.fieldKey,
            action: 'CORRECTED',
            newValue: parsedVal,
            note: editNote || undefined,
          }),
        },
      );
      setActive(res.extraction);
      setEditField(null);
      setEditValue('');
      setEditNote('');
      setBanner(`Corrected ${editField.label} and logged audit entry.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Correction failed');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            AI Document Extraction &amp; Human Verification
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Extracted fields include source page/cell references and confidence scores. OCR output is never treated as verified until reviewed.
          </p>
        </div>
      </div>

      {/* Honest Runtime Capabilities Banner */}
      {capabilities && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            !capabilities.serviceReachable
              ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
              : capabilities.health?.ocr_available
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
                : 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
          }`}
        >
          {!capabilities.serviceReachable ? (
            <span>
              Python document-service is offline ({capabilities.error}). Start it to extract PDFs/Excel/CSV.
            </span>
          ) : (
            <span>
              Document Service Online · PyMuPDF, openpyxl, pandas ready ·{' '}
              {capabilities.health?.ocr_available
                ? `Tesseract OCR v${capabilities.health.tesseract_version} active`
                : 'Tesseract OCR binary not installed (digital PDF/XLSX/CSV supported; scanned PDFs/images require manual review)'}
            </span>
          )}
        </div>
      )}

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

      {/* Trigger Processing Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <select
          value={selectedDocId}
          onChange={(e) => setSelectedDocId(e.target.value)}
          className="min-w-[260px] flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
        >
          {documents.length === 0 ? (
            <option value="">No uploaded documents available</option>
          ) : (
            documents.map((d) => (
              <option key={d.id} value={d.id}>
                {d.originalFileName} ({d.financialYear} / {d.category})
              </option>
            ))
          )}
        </select>
        <button
          type="button"
          disabled={!selectedDocId || processing}
          onClick={() => void handleProcess()}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          <Cpu className="h-4 w-4" />
          {processing ? 'Extracting...' : 'Run Extraction'}
        </button>
      </div>

      {loading ? (
        <div className="h-48 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
      ) : extractions.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <FileSearch className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-2 text-sm text-slate-500">
            Select a document above and run extraction to inspect fields and verify values.
          </p>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          {/* List */}
          <div className="space-y-2">
            {extractions.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActive(item)}
                className={`w-full rounded-xl border p-3.5 text-left transition ${
                  active?.id === item.id
                    ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                    : 'border-slate-200 bg-white hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {item.originalFileName}
                  </span>
                  <StatusBadge status={item.processingStatus} />
                </div>
                <div className="mt-1 text-xs text-slate-500">
                  {item.documentType} · {item.engineUsed} · Conf{' '}
                  {Math.round(item.overallConfidence * 100)}%
                </div>
              </button>
            ))}
          </div>

          {/* Detail & Verification */}
          {active && (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    {active.originalFileName}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Type: {active.documentType} · Engine: {active.engineUsed} · Verified:{' '}
                    {active.verificationSummary.verifiedCount +
                      active.verificationSummary.correctedCount}
                    /{active.verificationSummary.totalFields}
                  </p>
                </div>
                <StatusBadge status={active.processingStatus} />
              </div>

              {active.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  {active.warnings.map((w, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                  <thead className="text-left uppercase text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Field</th>
                      <th className="py-2 pr-3">Extracted Value</th>
                      <th className="py-2 pr-3">Source Ref</th>
                      <th className="py-2 pr-3">Conf</th>
                      <th className="py-2 pr-3">Status</th>
                      {canReview && <th className="py-2 text-right">Verify / Correct</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {active.extractedFields.map((f) => (
                      <tr key={f.fieldKey}>
                        <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-white">
                          {f.label}
                        </td>
                        <td className="py-2.5 pr-3">
                          {f.value !== null && f.value !== '' ? (
                            String(f.value)
                          ) : (
                            <span className="italic text-rose-500">Missing / Unreadable</span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-500">
                          {f.sourceReference || '—'}
                        </td>
                        <td className="py-2.5 pr-3">{Math.round(f.confidence * 100)}%</td>
                        <td className="py-2.5 pr-3">
                          <StatusBadge status={f.verificationStatus} />
                        </td>
                        {canReview && (
                          <td className="py-2.5 text-right">
                            <div className="inline-flex gap-1.5">
                              {f.value !== null && (
                                <button
                                  type="button"
                                  onClick={() => void handleVerifyField(f)}
                                  className="inline-flex items-center gap-1 rounded border border-emerald-200 px-2 py-1 text-[11px] text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900 dark:text-emerald-300"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Verify
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditField(f);
                                  setEditValue(f.value !== null ? String(f.value) : '');
                                }}
                                className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700"
                              >
                                <Edit3 className="h-3 w-3" />
                                Correct
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {active.correctionHistory.length > 0 && (
                <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
                  <h3 className="text-xs font-semibold uppercase text-slate-500">
                    Verification &amp; Correction History
                  </h3>
                  <div className="mt-2 space-y-1 text-xs text-slate-500">
                    {active.correctionHistory.map((h, idx) => (
                      <div key={idx}>
                        {h.action} <strong>{h.fieldKey}</strong> ({String(h.previousValue)} →{' '}
                        {String(h.newValue)}) by {h.correctedByRole} ·{' '}
                        {new Date(h.timestamp).toLocaleString()}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {editField && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleSaveCorrection}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Correct Field — {editField.label}
            </h3>
            <div className="mt-4 space-y-3">
              <input
                type="text"
                required
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                placeholder="Verified value"
              />
              <input
                type="text"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                placeholder="Verification note (optional)"
              />
            </div>
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setEditField(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
              >
                Save Correction
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
