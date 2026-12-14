import mongoose from 'mongoose';
import {
  Client,
  DocumentExtraction,
  DocumentRecord,
  type IItrLineItem,
  type IItrTaxPaidItem,
} from '../models/index.js';

export function computeDraftItrSummary(params: {
  regime: 'NEW' | 'OLD';
  incomeItems: IItrLineItem[];
  deductionItems: IItrLineItem[];
  taxesPaidItems: IItrTaxPaidItem[];
}) {
  const grossTotalIncome = Math.round(
    params.incomeItems.reduce((sum, i) => sum + (Number(i.amount) || 0), 0) * 100,
  ) / 100;
  const totalDeductions = Math.round(
    params.deductionItems.reduce((sum, d) => sum + (Number(d.amount) || 0), 0) * 100,
  ) / 100;
  const taxableIncome = Math.max(0, Math.round((grossTotalIncome - totalDeductions) * 100) / 100);
  const totalTaxesPaid = Math.round(
    params.taxesPaidItems.reduce((sum, t) => sum + (Number(t.amount) || 0), 0) * 100,
  ) / 100;

  // Transparent illustrative slab calculation ONLY when inputs exist; clearly flagged as draft estimate requiring CA verification
  let estimatedTaxBeforeCredits = 0;
  const explanations: string[] = [
    `Gross Total Income = ${grossTotalIncome.toFixed(2)} (sum of ${params.incomeItems.length} documented income source(s)).`,
    `Total Deductions = ${totalDeductions.toFixed(2)} (sum of ${params.deductionItems.length} documented deduction(s)).`,
    `Draft Taxable Income = ${taxableIncome.toFixed(2)}.`,
  ];

  if (taxableIncome > 0) {
    if (params.regime === 'NEW') {
      // Simplified illustrative progressive estimate; CA must apply exact applicable AY statutory slabs, surcharge & cess
      const slabs: Array<[number, number, number]> = [
        [0, 300000, 0],
        [300000, 700000, 0.05],
        [700000, 1000000, 0.1],
        [1000000, 1200000, 0.15],
        [1200000, 1500000, 0.2],
        [1500000, Infinity, 0.3],
      ];
      for (const [low, high, rate] of slabs) {
        if (taxableIncome > low) {
          estimatedTaxBeforeCredits += (Math.min(taxableIncome, high) - low) * rate;
        }
      }
      explanations.push(
        `Draft base slab estimate (illustrative NEW regime bands before cess/rebate/surcharge) = ${estimatedTaxBeforeCredits.toFixed(2)}.`,
      );
    } else {
      const slabs: Array<[number, number, number]> = [
        [0, 250000, 0],
        [250000, 500000, 0.05],
        [500000, 1000000, 0.2],
        [1000000, Infinity, 0.3],
      ];
      for (const [low, high, rate] of slabs) {
        if (taxableIncome > low) {
          estimatedTaxBeforeCredits += (Math.min(taxableIncome, high) - low) * rate;
        }
      }
      explanations.push(
        `Draft base slab estimate (illustrative OLD regime bands before cess/rebate/surcharge) = ${estimatedTaxBeforeCredits.toFixed(2)}.`,
      );
    }
  } else {
    explanations.push('Taxable income is 0; no estimated tax computed.');
  }

  estimatedTaxBeforeCredits = Math.round(estimatedTaxBeforeCredits * 100) / 100;
  const netPayableOrRefund =
    Math.round((estimatedTaxBeforeCredits - totalTaxesPaid) * 100) / 100;
  explanations.push(
    `Total Taxes Paid (TDS/Advance/Self-Assessment) = ${totalTaxesPaid.toFixed(2)}; Net Draft Payable/(Refund) = ${netPayableOrRefund.toFixed(2)}.`,
  );

  return {
    grossTotalIncome,
    totalDeductions,
    taxableIncome,
    estimatedTaxBeforeCredits,
    totalTaxesPaid,
    netPayableOrRefund,
    explanations,
    isFinal: false,
    disclaimer:
      'DRAFT CALCULATION ONLY. Do not treat as final tax liability. Qualified CA must verify residential status, statutory Finance Act amendments, rebates, surcharge, cess, and client disclosures before filing.',
  };
}

export async function gatherItrInitialData(params: {
  officeId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  financialYear: string;
}) {
  const [client, docs, extractions] = await Promise.all([
    Client.findOne({ _id: params.clientId, office_id: params.officeId }).lean(),
    DocumentRecord.find({
      office_id: params.officeId,
      clientId: params.clientId,
      financialYear: params.financialYear,
      status: { $nin: ['ARCHIVED', 'DELETED'] },
      isLatestVersion: true,
    }).lean(),
    DocumentExtraction.find({
      office_id: params.officeId,
      clientId: params.clientId,
    }).lean(),
  ]);

  const expectedDocs = [
    { key: 'BANK_STATEMENTS', label: 'Bank Statements for interest & cash flow verification' },
    { key: 'TAX_RECORDS', label: 'Form 26AS / AIS / TIS / TDS Certificates' },
  ];
  if (client?.entityType && client.entityType !== 'INDIVIDUAL') {
    expectedDocs.push(
      { key: 'PROFIT_AND_LOSS', label: 'Profit & Loss Statement' },
      { key: 'BALANCE_SHEET', label: 'Balance Sheet' },
    );
  } else {
    expectedDocs.push({ key: 'INCOME_PROOF', label: 'Form 16 / Salary / Income Supporting Proof' });
  }

  const missingItems: string[] = [];
  for (const exp of expectedDocs) {
    const found = docs.some(
      (d) =>
        d.category.toUpperCase() === exp.key ||
        d.originalFileName.toLowerCase().includes(exp.key.toLowerCase().replace(/_/g, ' ')),
    );
    if (!found) {
      missingItems.push(exp.label);
    }
  }

  const incomeItems: IItrLineItem[] = [];
  for (const ext of extractions) {
    const totalField = ext.extractedFields.find((f) => f.fieldKey === 'total_amount');
    if (totalField && typeof totalField.value === 'number' && totalField.value > 0) {
      incomeItems.push({
        itemKey: `ext-${String(ext._id)}`,
        category: ext.documentType,
        description: `Extracted from ${ext.originalFileName}`,
        amount: totalField.value,
        sourceDocument: ext.originalFileName,
        sourceReference: totalField.sourceReference || 'Extracted Summary',
        verified: totalField.verificationStatus === 'VERIFIED' || totalField.verificationStatus === 'CORRECTED',
      });
    }
  }

  return {
    linkedDocumentIds: docs.map((d) => d._id as mongoose.Types.ObjectId),
    incomeItems,
    missingItems,
  };
}
