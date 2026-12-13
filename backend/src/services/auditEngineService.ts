import mongoose from 'mongoose';
import {
  AuditChecklist,
  AuditFinding,
  AuditWorkingPaper,
  AuditWorkspace,
  DocumentExtraction,
  DocumentRecord,
  DocumentRequest,
  ReconciliationJob,
  ReconciliationResult,
  type AuditType,
  type IChecklistItem,
  type RiskLevel,
} from '../models/index.js';

export interface NormalizedTx {
  date: string;
  amount: number;
  narration: string;
  reference?: string;
  sourceDocument: string;
  sourceReference?: string;
}

export interface InvoiceRecordInput {
  invoiceNumber: string;
  invoiceDate: string;
  gstin?: string;
  partyName: string;
  taxableValue: number;
  cgst?: number;
  sgst?: number;
  igst?: number;
  totalAmount: number;
  sourceDocument?: string;
  sourceReference?: string;
}

export interface ExpenseIncomeEntryInput {
  date: string;
  category: string;
  partyName: string;
  amount: number;
  voucherRef?: string;
  entryType: 'EXPENSE' | 'INCOME';
  sourceDocument?: string;
  sourceReference?: string;
}

const GSTIN_REGEX = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const DEFAULT_CHECKLIST_TEMPLATES: Array<{
  itemKey: string;
  label: string;
  category: string;
  auditTypes?: AuditType[];
}> = [
  { itemKey: 'SALES_REGISTER', label: 'Sales Register', category: 'SALES_REGISTER' },
  { itemKey: 'PURCHASE_REGISTER', label: 'Purchase Register', category: 'PURCHASE_REGISTER' },
  { itemKey: 'BANK_STATEMENTS', label: 'Bank Statements', category: 'BANK_STATEMENTS' },
  { itemKey: 'CASH_BOOK', label: 'Cash Book', category: 'CASH_BOOK' },
  { itemKey: 'GENERAL_LEDGER', label: 'General Ledger', category: 'GENERAL_LEDGER' },
  { itemKey: 'TRIAL_BALANCE', label: 'Trial Balance', category: 'TRIAL_BALANCE' },
  { itemKey: 'BALANCE_SHEET', label: 'Balance Sheet', category: 'BALANCE_SHEET' },
  { itemKey: 'PROFIT_AND_LOSS', label: 'Profit and Loss Statement', category: 'PROFIT_AND_LOSS' },
  { itemKey: 'EXPENSE_RECORDS', label: 'Expense Records & Vouchers', category: 'EXPENSE_RECORDS' },
  { itemKey: 'GST_RECORDS', label: 'GST Returns & GSTR-2B/1 Records', category: 'GST_RECORDS' },
  { itemKey: 'TAX_RECORDS', label: 'Income Tax / TDS Records', category: 'TAX_RECORDS' },
  { itemKey: 'FIXED_ASSET_REGISTER', label: 'Fixed Asset Register', category: 'FIXED_ASSET_REGISTER' },
  { itemKey: 'SUPPORTING_INVOICES', label: 'Supporting Invoices', category: 'SUPPORTING_INVOICES' },
  { itemKey: 'PREVIOUS_AUDIT_REPORTS', label: 'Previous Audit Reports', category: 'PREVIOUS_AUDIT_REPORTS' },
];

export async function generateChecklistForWorkspace(params: {
  officeId: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  auditType: AuditType;
}) {
  const existingDocs = await DocumentRecord.find({
    office_id: params.officeId,
    clientId: params.clientId,
    financialYear: params.financialYear,
    status: { $nin: ['ARCHIVED', 'DELETED'] },
    isLatestVersion: true,
  }).lean();

  const items: IChecklistItem[] = DEFAULT_CHECKLIST_TEMPLATES.map((tpl) => {
    const matchedDoc = existingDocs.find(
      (d) =>
        d.category.toUpperCase() === tpl.category ||
        d.originalFileName.toLowerCase().includes(tpl.category.toLowerCase().replace(/_/g, ' ')),
    );
    return {
      itemKey: tpl.itemKey,
      label: tpl.label,
      category: tpl.category,
      required:
        params.auditType === 'GST_AUDIT'
          ? ['SALES_REGISTER', 'PURCHASE_REGISTER', 'GST_RECORDS', 'SUPPORTING_INVOICES'].includes(
              tpl.itemKey,
            )
          : true,
      status: matchedDoc ? 'RECEIVED' : 'MISSING',
      linkedDocumentId: matchedDoc?._id as mongoose.Types.ObjectId | undefined,
    };
  });

  return AuditChecklist.findOneAndUpdate(
    { office_id: params.officeId, workspaceId: params.workspaceId },
    {
      $set: {
        office_id: params.officeId,
        workspaceId: params.workspaceId,
        clientId: params.clientId,
        items,
      },
    },
    { upsert: true, new: true },
  );
}

function normalizeDateStr(raw: unknown): string {
  if (!raw) return '';
  const str = String(raw).trim();
  // Support YYYY-MM-DD or DD/MM/YYYY or DD-MM-YYYY
  const ddmmyyyy = str.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})$/);
  if (ddmmyyyy) {
    return `${ddmmyyyy[3]}-${ddmmyyyy[2].padStart(2, '0')}-${ddmmyyyy[1].padStart(2, '0')}`;
  }
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return str;
}

function dateDiffDays(a: string, b: string): number {
  const da = new Date(a);
  const db = new Date(b);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return 999;
  return Math.round(Math.abs(da.getTime() - db.getTime()) / (24 * 60 * 60 * 1000));
}

export function normalizeTabularRowsToTx(
  rows: Array<Record<string, unknown>>,
  sourceDocument: string,
): NormalizedTx[] {
  const out: NormalizedTx[] = [];
  for (const row of rows) {
    const dateRaw = row.date ?? row.tx_date ?? row.transaction_date ?? row['transaction date'];
    const debit = Number(row.debit ?? 0) || 0;
    const credit = Number(row.credit ?? 0) || 0;
    const explicitAmount = row.amount !== undefined ? Number(row.amount) : Number.NaN;
    const amount = !Number.isNaN(explicitAmount)
      ? Math.round(explicitAmount * 100) / 100
      : Math.round((credit - debit) * 100) / 100;
    const narration = String(
      row.narration ?? row.description ?? row.particulars ?? row.party ?? '',
    ).trim();
    const reference = row.reference !== undefined ? String(row.reference) : undefined;
    const sourceReference =
      typeof row._sourceReference === 'string' ? row._sourceReference : undefined;

    if (!dateRaw && amount === 0) continue;
    out.push({
      date: normalizeDateStr(dateRaw),
      amount,
      narration,
      reference,
      sourceDocument,
      sourceReference,
    });
  }
  return out;
}

export async function runBankReconciliationEngine(params: {
  officeId: mongoose.Types.ObjectId;
  workspaceId?: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  userId: mongoose.Types.ObjectId;
  bankEntries: NormalizedTx[];
  ledgerEntries: NormalizedTx[];
}) {
  const job = await ReconciliationJob.create({
    office_id: params.officeId,
    workspaceId: params.workspaceId,
    clientId: params.clientId,
    jobType: 'BANK_RECONCILIATION',
    status: 'NEEDS_REVIEW',
    createdByUserId: params.userId,
  });

  const resultsPayload: Array<Record<string, unknown>> = [];
  const findingsPayload: Array<Record<string, unknown>> = [];

  // 1. Detect duplicate bank entries
  const seenBankKeys = new Map<string, number>();
  for (let i = 0; i < params.bankEntries.length; i += 1) {
    const entry = params.bankEntries[i];
    const key = `${entry.date}|${entry.amount.toFixed(2)}|${entry.narration.toLowerCase()}`;
    if (seenBankKeys.has(key)) {
      resultsPayload.push({
        office_id: params.officeId,
        jobId: job._id,
        clientId: params.clientId,
        matchStatus: 'DUPLICATE_CANDIDATE',
        leftEntry: entry,
        amountDifference: 0,
        dateDifferenceDays: 0,
        confidence: 0.88,
        explanation: `Potential duplicate bank entry on ${entry.date} for ${entry.amount.toFixed(2)} (${entry.narration || 'no narration'}).`,
      });
      if (params.workspaceId) {
        findingsPayload.push({
          office_id: params.officeId,
          workspaceId: params.workspaceId,
          clientId: params.clientId,
          financialYear: params.financialYear,
          category: 'DUPLICATE_TRANSACTION',
          riskLevel: Math.abs(entry.amount) >= 50000 ? 'HIGH' : 'MEDIUM',
          status: 'AI_DETECTED',
          title: `Duplicate bank transaction candidate (${entry.amount.toFixed(2)})`,
          explanation: `Bank statement contains repeated entry on ${entry.date} matching amount ${entry.amount.toFixed(2)} and narration.`,
          evidence: [
            {
              sourceDocument: entry.sourceDocument,
              sourceReference: entry.sourceReference,
              detail: `${entry.date} | ${entry.amount.toFixed(2)} | ${entry.narration}`,
            },
          ],
          amountImpact: Math.abs(entry.amount),
          confidence: 0.88,
        });
      }
    } else {
      seenBankKeys.set(key, i);
    }
  }

  // 2. Match bank entries against ledger entries
  const matchedLedgerIndices = new Set<number>();
  let exactMatched = 0;
  let suggestedMatches = 0;
  let unmatchedLeft = 0;
  let amountDiscrepancies = 0;

  for (const bank of params.bankEntries) {
    let exactIdx = -1;
    for (let j = 0; j < params.ledgerEntries.length; j += 1) {
      if (matchedLedgerIndices.has(j)) continue;
      const led = params.ledgerEntries[j];
      if (bank.date === led.date && Math.abs(bank.amount - led.amount) < 0.01) {
        exactIdx = j;
        break;
      }
    }

    if (exactIdx !== -1) {
      matchedLedgerIndices.add(exactIdx);
      exactMatched += 1;
      resultsPayload.push({
        office_id: params.officeId,
        jobId: job._id,
        clientId: params.clientId,
        matchStatus: 'EXACT_MATCHED',
        leftEntry: bank,
        rightEntry: params.ledgerEntries[exactIdx],
        amountDifference: 0,
        dateDifferenceDays: 0,
        confidence: 0.98,
        explanation: `Exact date (${bank.date}) and amount (${bank.amount.toFixed(2)}) match between bank and ledger.`,
      });
      continue;
    }

    // Fuzzy / suggested match (never auto-finalized!)
    let bestFuzzyIdx = -1;
    let bestDiffDays = 999;
    let bestAmountDiff = 0;

    for (let j = 0; j < params.ledgerEntries.length; j += 1) {
      if (matchedLedgerIndices.has(j)) continue;
      const led = params.ledgerEntries[j];
      const dDiff = dateDiffDays(bank.date, led.date);
      const aDiff = Math.round((bank.amount - led.amount) * 100) / 100;

      if ((dDiff <= 5 && Math.abs(aDiff) < 0.01) || (dDiff <= 2 && Math.abs(aDiff) <= 50)) {
        if (dDiff < bestDiffDays) {
          bestFuzzyIdx = j;
          bestDiffDays = dDiff;
          bestAmountDiff = aDiff;
        }
      }
    }

    if (bestFuzzyIdx !== -1) {
      matchedLedgerIndices.add(bestFuzzyIdx);
      suggestedMatches += 1;
      if (Math.abs(bestAmountDiff) >= 0.01) amountDiscrepancies += 1;
      const led = params.ledgerEntries[bestFuzzyIdx];
      resultsPayload.push({
        office_id: params.officeId,
        jobId: job._id,
        clientId: params.clientId,
        matchStatus: 'SUGGESTED_MATCH',
        leftEntry: bank,
        rightEntry: led,
        amountDifference: bestAmountDiff,
        dateDifferenceDays: bestDiffDays,
        confidence: Math.abs(bestAmountDiff) < 0.01 ? 0.82 : 0.68,
        explanation: `Suggested match requiring CA review: date diff ${bestDiffDays} day(s), amount diff ${bestAmountDiff.toFixed(2)}.`,
      });
      continue;
    }

    unmatchedLeft += 1;
    resultsPayload.push({
      office_id: params.officeId,
      jobId: job._id,
      clientId: params.clientId,
      matchStatus: 'UNMATCHED_BANK',
      leftEntry: bank,
      amountDifference: bank.amount,
      dateDifferenceDays: 0,
      confidence: 0.9,
      explanation: `Unmatched bank entry on ${bank.date} for ${bank.amount.toFixed(2)} (${bank.narration || 'no narration'}).`,
    });

    if (params.workspaceId) {
      findingsPayload.push({
        office_id: params.officeId,
        workspaceId: params.workspaceId,
        clientId: params.clientId,
        financialYear: params.financialYear,
        category: 'BANK_RECONCILIATION',
        riskLevel: Math.abs(bank.amount) >= 25000 ? 'HIGH' : 'MEDIUM',
        status: 'AI_DETECTED',
        title: `Unmatched bank transaction (${bank.amount.toFixed(2)})`,
        explanation: `Bank entry on ${bank.date} has no corresponding ledger entry.`,
        evidence: [
          {
            sourceDocument: bank.sourceDocument,
            sourceReference: bank.sourceReference,
            detail: `${bank.date} | ${bank.amount.toFixed(2)} | ${bank.narration}`,
          },
        ],
        amountImpact: Math.abs(bank.amount),
        confidence: 0.9,
      });
    }
  }

  let unmatchedRight = 0;
  for (let j = 0; j < params.ledgerEntries.length; j += 1) {
    if (matchedLedgerIndices.has(j)) continue;
    unmatchedRight += 1;
    const led = params.ledgerEntries[j];
    resultsPayload.push({
      office_id: params.officeId,
      jobId: job._id,
      clientId: params.clientId,
      matchStatus: 'UNMATCHED_LEDGER',
      rightEntry: led,
      amountDifference: led.amount,
      dateDifferenceDays: 0,
      confidence: 0.9,
      explanation: `Unmatched ledger entry on ${led.date} for ${led.amount.toFixed(2)} (${led.narration || 'no narration'}).`,
    });
  }

  if (resultsPayload.length > 0) {
    await ReconciliationResult.insertMany(resultsPayload);
  }
  if (findingsPayload.length > 0) {
    await AuditFinding.insertMany(findingsPayload);
  }

  job.summary = {
    totalLeftEntries: params.bankEntries.length,
    totalRightEntries: params.ledgerEntries.length,
    exactMatched,
    suggestedMatches,
    unmatchedLeft,
    unmatchedRight,
    duplicateCandidates: resultsPayload.filter((r) => r.matchStatus === 'DUPLICATE_CANDIDATE').length,
    amountDiscrepancies,
  };
  job.status =
    suggestedMatches === 0 && unmatchedLeft === 0 && unmatchedRight === 0
      ? 'COMPLETED'
      : 'NEEDS_REVIEW';
  await job.save();

  if (params.workspaceId) {
    await AuditWorkspace.updateOne(
      { _id: params.workspaceId, office_id: params.officeId },
      {
        $inc: {
          totalTransactionsAnalyzed: params.bankEntries.length + params.ledgerEntries.length,
        },
        $set: { auditStatus: 'IN_PROGRESS' },
      },
    );
  }

  return { job, resultsCount: resultsPayload.length, findingsCount: findingsPayload.length };
}

export async function runPurchaseSalesGstReconciliation(params: {
  officeId: mongoose.Types.ObjectId;
  workspaceId?: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  userId: mongoose.Types.ObjectId;
  booksInvoices: InvoiceRecordInput[];
  gstInvoices: InvoiceRecordInput[];
}) {
  const job = await ReconciliationJob.create({
    office_id: params.officeId,
    workspaceId: params.workspaceId,
    clientId: params.clientId,
    jobType: 'PURCHASE_SALES_GST',
    status: 'NEEDS_REVIEW',
    createdByUserId: params.userId,
  });

  const resultsPayload: Array<Record<string, unknown>> = [];
  const findingsPayload: Array<Record<string, unknown>> = [];

  const seenInv = new Set<string>();
  const gstMap = new Map<string, InvoiceRecordInput>();

  for (const g of params.gstInvoices) {
    const key = `${g.invoiceNumber.trim().toUpperCase()}|${(g.gstin || '').trim().toUpperCase()}`;
    gstMap.set(key, g);
  }

  const matchedGstKeys = new Set<string>();
  let exactMatched = 0;
  let amountDiscrepancies = 0;
  let unmatchedLeft = 0;

  for (const inv of params.booksInvoices) {
    const invKey = `${inv.invoiceNumber.trim().toUpperCase()}|${(inv.gstin || '').trim().toUpperCase()}`;

    // 1. Duplicate invoice check
    if (seenInv.has(invKey)) {
      resultsPayload.push({
        office_id: params.officeId,
        jobId: job._id,
        clientId: params.clientId,
        matchStatus: 'DUPLICATE_CANDIDATE',
        leftEntry: inv,
        amountDifference: 0,
        dateDifferenceDays: 0,
        confidence: 0.95,
        explanation: `Duplicate invoice ${inv.invoiceNumber} for GSTIN ${inv.gstin || 'N/A'}.`,
      });
      if (params.workspaceId) {
        findingsPayload.push({
          office_id: params.officeId,
          workspaceId: params.workspaceId,
          clientId: params.clientId,
          financialYear: params.financialYear,
          category: 'DUPLICATE_TRANSACTION',
          riskLevel: 'HIGH',
          status: 'AI_DETECTED',
          title: `Duplicate invoice ${inv.invoiceNumber}`,
          explanation: `Invoice ${inv.invoiceNumber} appears multiple times in the accounting register.`,
          evidence: [
            {
              sourceDocument: inv.sourceDocument || 'Register',
              sourceReference: inv.sourceReference,
              detail: `Invoice ${inv.invoiceNumber} | Total ${inv.totalAmount}`,
            },
          ],
          amountImpact: inv.totalAmount,
          confidence: 0.95,
        });
      }
    } else {
      seenInv.add(invKey);
    }

    // 2. GSTIN validity check
    if (inv.gstin && !GSTIN_REGEX.test(inv.gstin.trim().toUpperCase())) {
      if (params.workspaceId) {
        findingsPayload.push({
          office_id: params.officeId,
          workspaceId: params.workspaceId,
          clientId: params.clientId,
          financialYear: params.financialYear,
          category: 'GST_MISMATCH',
          riskLevel: 'MEDIUM',
          status: 'AI_DETECTED',
          title: `Invalid GSTIN format on invoice ${inv.invoiceNumber}`,
          explanation: `GSTIN "${inv.gstin}" does not match the 15-character statutory Indian GSTIN structure.`,
          evidence: [
            {
              sourceDocument: inv.sourceDocument || 'Register',
              sourceReference: inv.sourceReference,
              detail: `Party: ${inv.partyName} | GSTIN: ${inv.gstin}`,
            },
          ],
          confidence: 0.99,
        });
      }
    }

    // 3. Arithmetic check: taxable + cgst + sgst + igst == totalAmount
    const taxSum = (inv.cgst || 0) + (inv.sgst || 0) + (inv.igst || 0);
    const expectedTotal = Math.round((inv.taxableValue + taxSum) * 100) / 100;
    const calcDiff = Math.round((inv.totalAmount - expectedTotal) * 100) / 100;
    if (Math.abs(calcDiff) > 1.0) {
      amountDiscrepancies += 1;
      if (params.workspaceId) {
        findingsPayload.push({
          office_id: params.officeId,
          workspaceId: params.workspaceId,
          clientId: params.clientId,
          financialYear: params.financialYear,
          category: 'CALCULATION_DISCREPANCY',
          riskLevel: Math.abs(calcDiff) >= 1000 ? 'HIGH' : 'MEDIUM',
          status: 'AI_DETECTED',
          title: `GST/Total arithmetic mismatch on ${inv.invoiceNumber}`,
          explanation: `Taxable (${inv.taxableValue}) + GST (${taxSum}) = ${expectedTotal}, but recorded total is ${inv.totalAmount} (diff ${calcDiff}).`,
          evidence: [
            {
              sourceDocument: inv.sourceDocument || 'Register',
              sourceReference: inv.sourceReference,
              detail: `Expected ${expectedTotal}, Recorded ${inv.totalAmount}`,
            },
          ],
          amountImpact: Math.abs(calcDiff),
          confidence: 0.99,
        });
      }
    }

    // 4. Compare against GST records
    const gstMatch = gstMap.get(invKey);
    if (!gstMatch) {
      unmatchedLeft += 1;
      resultsPayload.push({
        office_id: params.officeId,
        jobId: job._id,
        clientId: params.clientId,
        matchStatus: 'MISMATCH',
        leftEntry: inv,
        amountDifference: inv.totalAmount,
        dateDifferenceDays: 0,
        confidence: 0.93,
        explanation: `Invoice ${inv.invoiceNumber} (${inv.totalAmount}) found in books but missing from imported GST records.`,
      });
      if (params.workspaceId) {
        findingsPayload.push({
          office_id: params.officeId,
          workspaceId: params.workspaceId,
          clientId: params.clientId,
          financialYear: params.financialYear,
          category: 'GST_MISMATCH',
          riskLevel: inv.totalAmount >= 20000 ? 'HIGH' : 'MEDIUM',
          status: 'AI_DETECTED',
          title: `Missing in GST records: ${inv.invoiceNumber}`,
          explanation: `Invoice ${inv.invoiceNumber} from ${inv.partyName} (${inv.totalAmount}) is recorded in books but absent in imported GST data.`,
          evidence: [
            {
              sourceDocument: inv.sourceDocument || 'Books Register',
              sourceReference: inv.sourceReference,
              detail: `Invoice ${inv.invoiceNumber} | Total ${inv.totalAmount}`,
            },
          ],
          amountImpact: inv.totalAmount,
          confidence: 0.93,
        });
      }
      continue;
    }

    matchedGstKeys.add(invKey);
    const totalDiff = Math.round((inv.totalAmount - gstMatch.totalAmount) * 100) / 100;
    const taxBooks = (inv.cgst || 0) + (inv.sgst || 0) + (inv.igst || 0);
    const taxGst = (gstMatch.cgst || 0) + (gstMatch.sgst || 0) + (gstMatch.igst || 0);
    const taxDiff = Math.round((taxBooks - taxGst) * 100) / 100;

    if (Math.abs(totalDiff) <= 1.0 && Math.abs(taxDiff) <= 1.0) {
      exactMatched += 1;
      resultsPayload.push({
        office_id: params.officeId,
        jobId: job._id,
        clientId: params.clientId,
        matchStatus: 'EXACT_MATCHED',
        leftEntry: inv,
        rightEntry: gstMatch,
        amountDifference: 0,
        dateDifferenceDays: dateDiffDays(inv.invoiceDate, gstMatch.invoiceDate),
        confidence: 0.99,
        explanation: `Invoice ${inv.invoiceNumber} matches GST record.`,
      });
    } else {
      amountDiscrepancies += 1;
      resultsPayload.push({
        office_id: params.officeId,
        jobId: job._id,
        clientId: params.clientId,
        matchStatus: 'MISMATCH',
        leftEntry: inv,
        rightEntry: gstMatch,
        amountDifference: totalDiff,
        dateDifferenceDays: dateDiffDays(inv.invoiceDate, gstMatch.invoiceDate),
        confidence: 0.96,
        explanation: `Invoice ${inv.invoiceNumber} differs between books (${inv.totalAmount}) and GST (${gstMatch.totalAmount}); tax diff ${taxDiff}.`,
      });
      if (params.workspaceId) {
        findingsPayload.push({
          office_id: params.officeId,
          workspaceId: params.workspaceId,
          clientId: params.clientId,
          financialYear: params.financialYear,
          category: 'GST_MISMATCH',
          riskLevel: Math.abs(taxDiff) >= 5000 || Math.abs(totalDiff) >= 25000 ? 'CRITICAL' : 'HIGH',
          status: 'AI_DETECTED',
          title: `Books vs GST mismatch on ${inv.invoiceNumber}`,
          explanation: `Books total ${inv.totalAmount} (tax ${taxBooks}) vs GST total ${gstMatch.totalAmount} (tax ${taxGst}).`,
          evidence: [
            {
              sourceDocument: inv.sourceDocument || 'Books Register',
              sourceReference: inv.sourceReference,
              detail: `Books: ${inv.totalAmount}`,
            },
            {
              sourceDocument: gstMatch.sourceDocument || 'GST Records',
              sourceReference: gstMatch.sourceReference,
              detail: `GST: ${gstMatch.totalAmount}`,
            },
          ],
          amountImpact: Math.max(Math.abs(totalDiff), Math.abs(taxDiff)),
          confidence: 0.96,
        });
      }
    }
  }

  let unmatchedRight = 0;
  for (const [k, g] of gstMap.entries()) {
    if (matchedGstKeys.has(k)) continue;
    unmatchedRight += 1;
    resultsPayload.push({
      office_id: params.officeId,
      jobId: job._id,
      clientId: params.clientId,
      matchStatus: 'MISMATCH',
      rightEntry: g,
      amountDifference: g.totalAmount,
      dateDifferenceDays: 0,
      confidence: 0.92,
      explanation: `Invoice ${g.invoiceNumber} (${g.totalAmount}) appears in GST records but is missing from books.`,
    });
    if (params.workspaceId) {
      findingsPayload.push({
        office_id: params.officeId,
        workspaceId: params.workspaceId,
        clientId: params.clientId,
        financialYear: params.financialYear,
        category: 'PURCHASE_SALES_MATCH',
        riskLevel: g.totalAmount >= 25000 ? 'HIGH' : 'MEDIUM',
        status: 'AI_DETECTED',
        title: `Missing in books: ${g.invoiceNumber}`,
        explanation: `Invoice ${g.invoiceNumber} (${g.totalAmount}) is reported in GST records but absent from accounting books.`,
        evidence: [
          {
            sourceDocument: g.sourceDocument || 'GST Records',
            sourceReference: g.sourceReference,
            detail: `Party: ${g.partyName} | Total: ${g.totalAmount}`,
          },
        ],
        amountImpact: g.totalAmount,
        confidence: 0.92,
      });
    }
  }

  if (resultsPayload.length > 0) await ReconciliationResult.insertMany(resultsPayload);
  if (findingsPayload.length > 0) await AuditFinding.insertMany(findingsPayload);

  job.summary = {
    totalLeftEntries: params.booksInvoices.length,
    totalRightEntries: params.gstInvoices.length,
    exactMatched,
    suggestedMatches: 0,
    unmatchedLeft,
    unmatchedRight,
    duplicateCandidates: resultsPayload.filter((r) => r.matchStatus === 'DUPLICATE_CANDIDATE').length,
    amountDiscrepancies,
  };
  job.status = findingsPayload.length === 0 ? 'COMPLETED' : 'NEEDS_REVIEW';
  await job.save();

  if (params.workspaceId) {
    await AuditWorkspace.updateOne(
      { _id: params.workspaceId, office_id: params.officeId },
      {
        $inc: {
          totalTransactionsAnalyzed: params.booksInvoices.length + params.gstInvoices.length,
        },
        $set: { auditStatus: 'IN_PROGRESS' },
      },
    );
  }

  return { job, findingsCount: findingsPayload.length };
}

export async function runExpenseIncomeVerification(params: {
  officeId: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
  entries: ExpenseIncomeEntryInput[];
}) {
  const findings: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  const amounts = params.entries.map((e) => Math.abs(e.amount));
  const mean = amounts.length > 0 ? amounts.reduce((s, a) => s + a, 0) / amounts.length : 0;
  const variance =
    amounts.length > 1
      ? amounts.reduce((s, a) => s + (a - mean) ** 2, 0) / amounts.length
      : 0;
  const stdDev = Math.sqrt(variance);

  for (const entry of params.entries) {
    const key = `${entry.entryType}|${entry.date}|${entry.partyName.toLowerCase()}|${entry.amount.toFixed(2)}`;
    if (seen.has(key)) {
      findings.push({
        office_id: params.officeId,
        workspaceId: params.workspaceId,
        clientId: params.clientId,
        financialYear: params.financialYear,
        category: 'DUPLICATE_TRANSACTION',
        riskLevel: 'MEDIUM',
        status: 'AI_DETECTED',
        title: `Duplicate ${entry.entryType.toLowerCase()} entry: ${entry.partyName}`,
        explanation: `Repeated ${entry.entryType.toLowerCase()} of ${entry.amount.toFixed(2)} for ${entry.partyName} on ${entry.date}.`,
        evidence: [
          {
            sourceDocument: entry.sourceDocument || 'Expense/Income Register',
            sourceReference: entry.sourceReference,
            detail: `${entry.category} | ${entry.amount.toFixed(2)}`,
          },
        ],
        amountImpact: Math.abs(entry.amount),
        confidence: 0.89,
      });
    } else {
      seen.add(key);
    }

    if (entry.entryType === 'EXPENSE' && Math.abs(entry.amount) >= 25000 && !entry.voucherRef) {
      findings.push({
        office_id: params.officeId,
        workspaceId: params.workspaceId,
        clientId: params.clientId,
        financialYear: params.financialYear,
        category: 'MISSING_DOCUMENT',
        riskLevel: 'HIGH',
        status: 'AI_DETECTED',
        title: `Missing supporting voucher reference for ${entry.category} (${entry.amount})`,
        explanation: `Expense of ${entry.amount} to ${entry.partyName} has no supporting invoice or voucher reference attached.`,
        evidence: [
          {
            sourceDocument: entry.sourceDocument || 'Expense Register',
            sourceReference: entry.sourceReference,
            detail: `${entry.date} | ${entry.partyName}`,
          },
        ],
        amountImpact: Math.abs(entry.amount),
        confidence: 0.94,
      });
    }

    if (
      amounts.length >= 4 &&
      stdDev > 0 &&
      Math.abs(entry.amount) > mean + 2 * stdDev &&
      Math.abs(entry.amount) > 10000
    ) {
      const riskLevel: RiskLevel =
        Math.abs(entry.amount) > mean + 3 * stdDev ? 'HIGH' : 'MEDIUM';
      findings.push({
        office_id: params.officeId,
        workspaceId: params.workspaceId,
        clientId: params.clientId,
        financialYear: params.financialYear,
        category: entry.entryType === 'EXPENSE' ? 'EXPENSE_ANOMALY' : 'INCOME_ANOMALY',
        riskLevel,
        status: 'AI_DETECTED',
        title: `Unusual ${entry.entryType.toLowerCase()} amount in ${entry.category}`,
        explanation: `Amount ${entry.amount.toFixed(2)} exceeds 2 standard deviations above the sample mean (${mean.toFixed(2)}). Flagged for vouching verification.`,
        evidence: [
          {
            sourceDocument: entry.sourceDocument || 'Expense/Income Register',
            sourceReference: entry.sourceReference,
            detail: `${entry.date} | ${entry.partyName} | Mean ${mean.toFixed(2)}`,
          },
        ],
        amountImpact: Math.abs(entry.amount),
        confidence: 0.81,
      });
    }
  }

  const created = findings.length > 0 ? await AuditFinding.insertMany(findings) : [];
  await AuditWorkspace.updateOne(
    { _id: params.workspaceId, office_id: params.officeId },
    { $inc: { totalTransactionsAnalyzed: params.entries.length } },
  );

  return created;
}

export async function generateDraftWorkingPaper(params: {
  officeId: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
}) {
  const [workspace, checklist, findings, recJobs, docs] = await Promise.all([
    AuditWorkspace.findOne({ _id: params.workspaceId, office_id: params.officeId }).lean(),
    AuditChecklist.findOne({ workspaceId: params.workspaceId, office_id: params.officeId }).lean(),
    AuditFinding.find({ workspaceId: params.workspaceId, office_id: params.officeId }).lean(),
    ReconciliationJob.find({ workspaceId: params.workspaceId, office_id: params.officeId }).lean(),
    DocumentRecord.find({
      office_id: params.officeId,
      status: { $nin: ['ARCHIVED', 'DELETED'] },
      isLatestVersion: true,
    })
      .select('originalFileName financialYear category')
      .lean(),
  ]);

  if (!workspace) {
    return null;
  }

  const clientDocs = docs.filter((d) => d.financialYear === workspace.financialYear);
  const missingDocs = (checklist?.items || []).filter((i) => i.status === 'MISSING').map((i) => i.label);

  const paper = await AuditWorkingPaper.create({
    office_id: params.officeId,
    workspaceId: params.workspaceId,
    clientId: workspace.clientId,
    title: `Draft Working Paper — ${workspace.title} (FY ${workspace.financialYear})`,
    auditObjective: `Execute ${workspace.auditType.replace(/_/g, ' ')} procedures within scope: ${workspace.auditScope}`,
    sourceDocuments: clientDocs.map((d) => `${d.originalFileName} (${d.category})`),
    proceduresPerformed: [
      'Document completeness verification against configurable audit checklist',
      'Automated transaction extraction & human-verified field validation',
      'Bank statement to ledger reconciliation and duplicate scan',
      'Purchase/Sales & GST consistency verification',
      'Statistical expense/income anomaly and supporting voucher review',
    ],
    reconciliationSummary: {
      reconciliationJobsRun: recJobs.length,
      totalTransactionsAnalyzed: workspace.totalTransactionsAnalyzed,
      exactMatched: recJobs.reduce((s, j) => s + (j.summary?.exactMatched || 0), 0),
      unmatchedEntries: recJobs.reduce(
        (s, j) => s + (j.summary?.unmatchedLeft || 0) + (j.summary?.unmatchedRight || 0),
        0,
      ),
    },
    exceptionsIdentified: findings.map((f) => ({
      findingId: String(f._id),
      title: f.title,
      riskLevel: f.riskLevel,
      status: f.status,
      evidenceRef: f.evidence?.[0]?.sourceDocument || 'Internal Analysis',
    })),
    evidenceReferences: findings.flatMap((f) =>
      (f.evidence || []).map((e) => `${e.sourceDocument}${e.sourceReference ? ` (${e.sourceReference})` : ''}`),
    ),
    reviewerComments: findings.map((f) => f.reviewerComment).filter((c): c is string => Boolean(c)),
    pendingIssues: [
      ...missingDocs.map((m) => `Missing document: ${m}`),
      ...findings
        .filter((f) => ['AI_DETECTED', 'PENDING_REVIEW', 'ESCALATED'].includes(f.status))
        .map((f) => `[${f.riskLevel}] ${f.title} (${f.status})`),
    ],
    finalStatus: 'DRAFT',
    generatedByUserId: params.userId,
  });

  return paper;
}

export async function buildDraftAuditReport(params: {
  officeId: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
}) {
  const [workspace, checklist, findings, workingPapers] = await Promise.all([
    AuditWorkspace.findOne({ _id: params.workspaceId, office_id: params.officeId }).lean(),
    AuditChecklist.findOne({ workspaceId: params.workspaceId, office_id: params.officeId }).lean(),
    AuditFinding.find({ workspaceId: params.workspaceId, office_id: params.officeId }).lean(),
    AuditWorkingPaper.find({ workspaceId: params.workspaceId, office_id: params.officeId })
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  if (!workspace) return null;

  const verifiedFacts = findings
    .filter((f) => f.status === 'CONFIRMED' || f.status === 'RESOLVED')
    .map((f) => ({
      id: String(f._id),
      title: f.title,
      riskLevel: f.riskLevel,
      status: f.status,
      reviewerComment: f.reviewerComment,
      evidence: f.evidence,
    }));

  const aiObservations = findings
    .filter((f) => f.status === 'AI_DETECTED' || f.status === 'PENDING_REVIEW')
    .map((f) => ({
      id: String(f._id),
      label: 'AI-Generated Observation (Requires Qualified CA Review)',
      title: f.title,
      riskLevel: f.riskLevel,
      explanation: f.explanation,
      confidence: f.confidence,
      evidence: f.evidence,
    }));

  const unresolvedIssues = [
    ...(checklist?.items || [])
      .filter((i) => i.status === 'MISSING' || i.status === 'REQUESTED')
      .map((i) => ({ type: 'CHECKLIST_GAP', detail: `${i.label} (${i.status})` })),
    ...findings
      .filter((f) => f.status === 'ESCALATED')
      .map((f) => ({ type: 'ESCALATED_FINDING', detail: `${f.title} [${f.riskLevel}]` })),
  ];

  return {
    disclaimer:
      'DRAFT REPORT FOR CA REVIEW ONLY. AI-assisted preparation never constitutes an issued or signed statutory audit report. A qualified Chartered Accountant must verify findings, exercise professional judgment, and explicitly sign off.',
    workspace: {
      id: String(workspace._id),
      title: workspace.title,
      financialYear: workspace.financialYear,
      auditType: workspace.auditType,
      auditStatus: workspace.auditStatus,
      reviewStatus: workspace.reviewStatus,
      completionStatus: workspace.completionStatus,
      approvedAt: workspace.approvedAt,
    },
    verifiedFacts,
    aiObservations,
    unresolvedIssues,
    caReviewedConclusions: workspace.caSignOffNote
      ? [workspace.caSignOffNote]
      : findings
          .filter((f) => f.status === 'CONFIRMED' && f.reviewerComment)
          .map((f) => f.reviewerComment as string),
    pendingApprovals: {
      unreviewedFindingsCount: aiObservations.length,
      unapprovedWorkingPapersCount: workingPapers.filter((w) => w.finalStatus !== 'APPROVED_BY_CA')
        .length,
      caSignOffCompleted: workspace.completionStatus === 'SIGNED_OFF_BY_CA',
    },
  };
}

export async function computeWorkspaceProgress(params: {
  officeId: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
}) {
  const [workspace, checklist, findings, recJobs, openRequests, extractionsCount] =
    await Promise.all([
      AuditWorkspace.findOne({ _id: params.workspaceId, office_id: params.officeId }).lean(),
      AuditChecklist.findOne({ workspaceId: params.workspaceId, office_id: params.officeId }).lean(),
      AuditFinding.find({ workspaceId: params.workspaceId, office_id: params.officeId }).lean(),
      ReconciliationJob.find({ workspaceId: params.workspaceId, office_id: params.officeId }).lean(),
      DocumentRequest.countDocuments({
        office_id: params.officeId,
        status: { $in: ['PENDING', 'SUBMITTED'] },
      }),
      DocumentExtraction.countDocuments({ office_id: params.officeId }),
    ]);

  if (!workspace) return null;

  const items = checklist?.items || [];
  const totalChecklist = items.length;
  const docsReceived = items.filter((i) => i.status === 'RECEIVED' || i.status === 'VERIFIED').length;
  const docsMissing = items.filter((i) => i.status === 'MISSING').length;

  const totalFindings = findings.length;
  const reviewedFindings = findings.filter((f) =>
    ['CONFIRMED', 'REJECTED', 'RESOLVED'].includes(f.status),
  ).length;
  const pendingReviewFindings = findings.filter((f) =>
    ['AI_DETECTED', 'PENDING_REVIEW', 'ESCALATED'].includes(f.status),
  ).length;

  const bottlenecks: string[] = [];
  let nextAction = 'Ready for final CA review and sign-off.';

  if (docsMissing > 0) {
    bottlenecks.push(`${docsMissing} required checklist document(s) still missing`);
    nextAction = 'Request missing checklist documents from client portal.';
  } else if (recJobs.length === 0) {
    bottlenecks.push('No bank or GST reconciliation jobs executed yet');
    nextAction = 'Run automated Bank Reconciliation and Purchase/Sales GST matching.';
  } else if (pendingReviewFindings > 0) {
    bottlenecks.push(`${pendingReviewFindings} AI-detected finding(s) awaiting CA review`);
    nextAction = 'Review and confirm/reject pending AI findings before drafting final report.';
  } else if (workspace.completionStatus !== 'SIGNED_OFF_BY_CA') {
    bottlenecks.push('Final CA professional sign-off pending');
    nextAction = 'Generate working papers and complete CA Owner sign-off.';
  }

  return {
    workspaceId: String(workspace._id),
    targetDays: workspace.targetDays,
    acceleratedWorkflowNote:
      '2-day audit preparation target applies only where document quality, volume, and scope permit; statutory sign-off remains strictly under CA control.',
    documentsReceived: docsReceived,
    documentsMissing: docsMissing,
    checklistCompletionPct: totalChecklist > 0 ? Math.round((docsReceived / totalChecklist) * 100) : 0,
    extractionsProcessed: extractionsCount,
    reconciliationJobsCount: recJobs.length,
    totalFindings,
    reviewedFindings,
    pendingReviewFindings,
    reviewProgressPct:
      totalFindings > 0 ? Math.round((reviewedFindings / totalFindings) * 100) : 100,
    pendingClientResponses: openRequests,
    bottlenecks,
    nextAction,
  };
}
