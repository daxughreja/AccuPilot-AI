import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import ExcelJS from 'exceljs';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { DocumentRecord, type IGstInvoiceRow } from '../models/index.js';
import { AppError } from '../utils/errors.js';
import { validateUploadedDocumentFile } from '../utils/fileValidation.js';
import { promoteStagedFileToPrivateStorage } from '../utils/storage.js';
import type { NormalizedTx } from './auditEngineService.js';

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export async function parseTabularFileFromDisk(params: {
  filePath: string;
  extension: string;
  sourceDocument: string;
}): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];

  if (params.extension === 'csv') {
    const content = await fs.readFile(params.filePath, 'utf8');
    const lines = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) return rows;
    const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
    for (let i = 1; i < lines.length; i += 1) {
      const cells = parseCsvLine(lines[i]);
      const obj: Record<string, unknown> = {
        _sourceDocument: params.sourceDocument,
        _sourceReference: `CSV!Row${i + 1}`,
      };
      headers.forEach((h, idx) => {
        if (h) obj[h] = cells[idx] ?? '';
      });
      rows.push(obj);
    }
    return rows;
  }

  if (params.extension === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(params.filePath);
    const ws = wb.worksheets[0];
    if (!ws) return rows;
    const headers: string[] = [];
    ws.eachRow((row, rowNum) => {
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      if (rowNum === 1) {
        for (const v of vals) {
          headers.push(String(v ?? '').trim().toLowerCase());
        }
        return;
      }
      const obj: Record<string, unknown> = {
        _sourceDocument: params.sourceDocument,
        _sourceReference: `${ws.name}!Row${rowNum}`,
      };
      let hasData = false;
      headers.forEach((h, idx) => {
        if (!h) return;
        const val = vals[idx];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          hasData = true;
          obj[h] = typeof val === 'object' && 'result' in (val as object) ? (val as { result: unknown }).result : val;
        }
      });
      if (hasData) rows.push(obj);
    });
    return rows;
  }

  throw new AppError('Only CSV and XLSX files are supported for tabular import', 400, 'INVALID_FILE_TYPE');
}

export async function storeImmutableImportFileAndParse(params: {
  file: Express.Multer.File;
  officeId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  userRole: string;
  financialYear: string;
  category: string;
}): Promise<{ documentId: mongoose.Types.ObjectId; rows: Array<Record<string, unknown>>; fileName: string }> {
  const safeName = path.basename(params.file.originalname).trim() || 'import.csv';
  const ext = safeName.split('.').pop()?.toLowerCase() || '';
  if (ext !== 'csv' && ext !== 'xlsx') {
    throw new AppError('Only CSV and XLSX tabular files are supported here', 400, 'INVALID_FILE_TYPE');
  }

  const maxBytes = env.MAX_FILE_SIZE_MB * 1024 * 1024;
  const check = await validateUploadedDocumentFile({
    filePath: params.file.path,
    extension: ext,
    mimeType: params.file.mimetype,
    sizeBytes: params.file.size,
    maxBytes,
  });
  if (!check.valid) {
    throw new AppError(check.message || 'Invalid uploaded file', 400, check.code || 'INVALID_FILE');
  }

  const rows = await parseTabularFileFromDisk({
    filePath: params.file.path,
    extension: ext,
    sourceDocument: safeName,
  });

  const { storageKey, sha256, sizeBytes } = await promoteStagedFileToPrivateStorage({
    stagedFilePath: params.file.path,
    officeId: String(params.officeId),
    clientId: String(params.clientId),
    extension: ext,
  });

  const safeCat = params.category.trim().toUpperCase().replace(/\s+/g, '_');
  const doc = await DocumentRecord.create({
    office_id: params.officeId,
    clientId: params.clientId,
    financialYear: params.financialYear,
    category: safeCat,
    folderPath: `${params.financialYear}/${safeCat}`,
    documentGroupId: crypto.randomUUID(),
    originalFileName: safeName,
    mimeType: params.file.mimetype,
    extension: ext,
    sizeBytes,
    storageKey,
    sha256,
    version: 1,
    isLatestVersion: true,
    originalImmutablePreserved: true,
    clientVisible: false,
    uploadedByUserId: params.userId,
    history: [
      {
        action: 'UPLOADED',
        actorUserId: params.userId,
        actorRole: params.userRole,
        timestamp: new Date(),
        details: `Immutable source imported for ${safeCat}`,
      },
    ],
  });

  return { documentId: doc._id as mongoose.Types.ObjectId, rows, fileName: safeName };
}

function toNum(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const n = Number(v.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function mapRowsToGstInvoices(
  rows: Array<Record<string, unknown>>,
  fallbackSource: string,
): IGstInvoiceRow[] {
  return rows
    .map((r) => {
      const invoiceNumber = String(
        r['invoice no'] ?? r.invoice_no ?? r.invoice_number ?? r['inv no'] ?? r.invoiceno ?? '',
      ).trim();
      const invoiceDate = String(
        r['invoice date'] ?? r.invoice_date ?? r.date ?? '',
      ).trim();
      const gstinRaw = r.gstin ?? r['vendor gstin'] ?? r['party gstin'] ?? r.gst_no;
      const gstin = gstinRaw ? String(gstinRaw).trim().toUpperCase() : undefined;
      const partyName = String(
        r.party ?? r['party name'] ?? r.vendor ?? r.supplier ?? r.customer ?? 'Unknown Party',
      ).trim();
      const taxableValue = toNum(r['taxable value'] ?? r.taxable_value ?? r.taxable ?? r.base_amount);
      const cgst = toNum(r.cgst);
      const sgst = toNum(r.sgst);
      const igst = toNum(r.igst);
      const totalRaw = r['total amount'] ?? r.total_amount ?? r.total ?? r.amount;
      const totalAmount = totalRaw !== undefined && totalRaw !== '' ? toNum(totalRaw) : taxableValue + cgst + sgst + igst;

      return {
        invoiceNumber,
        invoiceDate,
        gstin,
        partyName,
        taxableValue,
        cgst,
        sgst,
        igst,
        totalAmount,
        sourceDocument: String(r._sourceDocument || fallbackSource),
        sourceReference: r._sourceReference ? String(r._sourceReference) : undefined,
      };
    })
    .filter((inv) => Boolean(inv.invoiceNumber));
}

export function mapRowsToNormalizedTransactions(
  rows: Array<Record<string, unknown>>,
  fallbackSource: string,
): NormalizedTx[] {
  const out: NormalizedTx[] = [];
  for (const r of rows) {
    const dateRaw = r.date ?? r['tx date'] ?? r.transaction_date ?? r['transaction date'];
    const debit = toNum(r.debit);
    const credit = toNum(r.credit);
    const hasExplicitAmount = r.amount !== undefined && String(r.amount).trim() !== '';
    const amount = hasExplicitAmount
      ? Math.round(toNum(r.amount) * 100) / 100
      : Math.round((credit - debit) * 100) / 100;
    const narration = String(
      r.narration ?? r.description ?? r.particulars ?? r.party ?? '',
    ).trim();
    if (!dateRaw && amount === 0) continue;

    // Normalize DD/MM/YYYY or ISO date
    let normDate = String(dateRaw ?? '').trim();
    const ddmmyyyy = normDate.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})$/);
    if (ddmmyyyy) {
      normDate = `${ddmmyyyy[3]}-${ddmmyyyy[2].padStart(2, '0')}-${ddmmyyyy[1].padStart(2, '0')}`;
    } else if (normDate) {
      const parsed = new Date(normDate);
      if (!Number.isNaN(parsed.getTime())) {
        normDate = parsed.toISOString().slice(0, 10);
      }
    }

    out.push({
      date: normDate,
      amount,
      narration,
      reference: r.reference ? String(r.reference) : undefined,
      sourceDocument: String(r._sourceDocument || fallbackSource),
      sourceReference: r._sourceReference ? String(r._sourceReference) : undefined,
    });
  }
  return out;
}
