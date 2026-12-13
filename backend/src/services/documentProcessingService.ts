import { env } from '../config/env.js';
import { readPrivateFile } from '../utils/storage.js';
import { AppError } from '../utils/errors.js';

export interface PythonHealthResponse {
  status: string;
  service: string;
  ocr_available: boolean;
  tesseract_version: string | null;
  ocr_reason?: string | null;
  engines: {
    pymupdf: boolean;
    openpyxl: boolean;
    pandas: boolean;
    tesseract: boolean;
  };
}

export interface PythonExtractionResponse {
  documentType: string;
  engineUsed: string;
  ocrAvailable: boolean;
  processingStatus: 'COMPLETED' | 'OCR_UNAVAILABLE' | 'ENCRYPTED_OR_UNREADABLE' | 'FAILED';
  overallConfidence: number;
  warnings: string[];
  extractedFields: Array<{
    fieldKey: string;
    label: string;
    value: string | number | null;
    sourceDocument: string;
    sourceReference?: string | null;
    confidence: number;
    verificationStatus: 'PENDING_VERIFICATION' | 'NEEDS_REVIEW' | 'MISSING_OR_UNREADABLE';
  }>;
  tabularRows: Array<Record<string, unknown>>;
  textPreview?: string;
}

function getServiceBaseUrl(): string {
  return (process.env.DOCUMENT_SERVICE_URL || env.DOCUMENT_SERVICE_URL).replace(/\/+$/, '');
}

function getServiceSecret(): string {
  return process.env.DOCUMENT_SERVICE_SECRET || env.DOCUMENT_SERVICE_SECRET;
}

export async function fetchDocumentServiceCapabilities(): Promise<{
  serviceReachable: boolean;
  health?: PythonHealthResponse;
  error?: string;
}> {
  try {
    const res = await fetch(`${getServiceBaseUrl()}/health`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      return { serviceReachable: false, error: `Health endpoint returned ${res.status}` };
    }
    const health = (await res.json()) as PythonHealthResponse;
    return { serviceReachable: true, health };
  } catch (err) {
    return {
      serviceReachable: false,
      error: err instanceof Error ? err.message : 'Document service unreachable',
    };
  }
}

export async function extractDocumentViaService(params: {
  storageKey: string;
  fileName: string;
  mimeType: string;
}): Promise<PythonExtractionResponse> {
  const bytes = await readPrivateFile(params.storageKey);
  const form = new FormData();
  const blob = new Blob([new Uint8Array(bytes)], {
    type: params.mimeType || 'application/octet-stream',
  });
  form.append('file', blob, params.fileName);

  const headers: Record<string, string> = {};
  const secret = getServiceSecret();
  if (secret) {
    headers['X-Internal-Secret'] = secret;
  }

  let response: Response;
  try {
    response = await fetch(`${getServiceBaseUrl()}/extract`, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new AppError(
      `Python document-service unavailable: ${err instanceof Error ? err.message : 'connection failed'}`,
      503,
      'DOCUMENT_SERVICE_UNAVAILABLE',
    );
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    throw new AppError(
      `Document extraction failed (${response.status}): ${bodyText}`,
      502,
      'DOCUMENT_EXTRACTION_ERROR',
    );
  }

  return (await response.json()) as PythonExtractionResponse;
}
