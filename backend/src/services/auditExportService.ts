import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { IAuditWorkingPaper } from '../models/AuditWorkingPaper.js';

export async function exportWorkingPaperToExcel(paper: IAuditWorkingPaper): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AccuPilot AI';
  wb.created = new Date();

  const overview = wb.addWorksheet('Working Paper Summary');
  overview.columns = [
    { header: 'Section', key: 'section', width: 28 },
    { header: 'Details', key: 'details', width: 70 },
  ];
  overview.addRow({ section: 'Title', details: paper.title });
  overview.addRow({ section: 'Audit Objective', details: paper.auditObjective });
  overview.addRow({ section: 'Final Status', details: paper.finalStatus });
  overview.addRow({
    section: 'Source Documents',
    details: paper.sourceDocuments.join('; ') || 'None linked',
  });
  overview.addRow({
    section: 'Procedures Performed',
    details: paper.proceduresPerformed.join(' | '),
  });
  overview.addRow({
    section: 'Reconciliation Summary',
    details: JSON.stringify(paper.reconciliationSummary),
  });
  overview.addRow({
    section: 'Pending Issues',
    details: paper.pendingIssues.join(' | ') || 'None',
  });

  const exceptionsSheet = wb.addWorksheet('Exceptions & Evidence');
  exceptionsSheet.columns = [
    { header: 'Finding ID', key: 'findingId', width: 26 },
    { header: 'Title', key: 'title', width: 42 },
    { header: 'Risk Level', key: 'riskLevel', width: 14 },
    { header: 'Status', key: 'status', width: 18 },
    { header: 'Evidence Reference', key: 'evidenceRef', width: 32 },
  ];
  for (const ex of paper.exceptionsIdentified) {
    exceptionsSheet.addRow(ex);
  }

  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}

export async function exportWorkingPaperToPdf(paper: IAuditWorkingPaper): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 45 });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(Buffer.from(c)));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(16).text('AccuPilot AI — Audit Working Paper (Draft)');
    doc.moveDown(0.5);
    doc.fontSize(12).text(paper.title);
    doc.fontSize(9).fillColor('#555555').text(`Status: ${paper.finalStatus} | Generated: ${new Date().toISOString()}`);
    doc.moveDown(0.8);

    doc.fillColor('#000000').fontSize(11).text('1. Audit Objective', { underline: true });
    doc.fontSize(10).text(paper.auditObjective);
    doc.moveDown(0.6);

    doc.fontSize(11).text('2. Source Documents', { underline: true });
    for (const s of paper.sourceDocuments.slice(0, 20)) {
      doc.fontSize(9).text(`- ${s}`);
    }
    doc.moveDown(0.6);

    doc.fontSize(11).text('3. Procedures Performed', { underline: true });
    for (const p of paper.proceduresPerformed) {
      doc.fontSize(9).text(`- ${p}`);
    }
    doc.moveDown(0.6);

    doc.fontSize(11).text('4. Exceptions Identified', { underline: true });
    if (paper.exceptionsIdentified.length === 0) {
      doc.fontSize(9).text('No exceptions recorded.');
    } else {
      for (const ex of paper.exceptionsIdentified.slice(0, 30)) {
        doc.fontSize(9).text(`[${ex.riskLevel}] ${ex.title} (${ex.status}) — Ref: ${ex.evidenceRef}`);
      }
    }
    doc.moveDown(0.6);

    doc.fontSize(11).text('5. Pending Issues & Disclaimer', { underline: true });
    for (const pi of paper.pendingIssues.slice(0, 20)) {
      doc.fontSize(9).text(`- ${pi}`);
    }
    doc.moveDown(0.8);
    doc
      .fontSize(8)
      .fillColor('#666666')
      .text(
        'NOTICE: This working paper is AI-assisted preparation output. A qualified Chartered Accountant must verify findings and approve before statutory sign-off.',
      );

    doc.end();
  });
}
