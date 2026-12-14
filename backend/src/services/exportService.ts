import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';

export interface ExcelSheetSpec {
  name: string;
  columns: Array<{ header: string; key: string; width?: number }>;
  rows: Array<Record<string, unknown>>;
}

export interface PdfSectionSpec {
  heading: string;
  lines: string[];
}

export async function buildExcelWorkbookBuffer(sheets: ExcelSheetSpec[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AccuPilot AI';
  wb.created = new Date();

  for (const spec of sheets) {
    const safeName = spec.name.replace(/[\\/*?:[\]]/g, '').slice(0, 31) || 'Sheet';
    const ws = wb.addWorksheet(safeName);
    ws.columns = spec.columns.map((c) => ({
      header: c.header,
      key: c.key,
      width: c.width || 22,
    }));
    for (const row of spec.rows) {
      ws.addRow(row);
    }
  }

  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}

export async function buildPdfReportBuffer(params: {
  title: string;
  subtitle?: string;
  sections: PdfSectionSpec[];
  disclaimer?: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 42 });
    const chunks: Buffer[] = [];
    doc.on('data', (c) => chunks.push(Buffer.from(c)));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(16).fillColor('#111827').text(`AccuPilot AI — ${params.title}`);
    if (params.subtitle) {
      doc.moveDown(0.3);
      doc.fontSize(10).fillColor('#4B5563').text(params.subtitle);
    }
    doc.fontSize(8).fillColor('#6B7280').text(`Generated: ${new Date().toISOString()}`);
    doc.moveDown(0.8);

    for (const section of params.sections) {
      doc.fontSize(11).fillColor('#111827').text(section.heading, { underline: true });
      doc.moveDown(0.25);
      if (section.lines.length === 0) {
        doc.fontSize(9).fillColor('#6B7280').text('No records.');
      } else {
        for (const line of section.lines.slice(0, 80)) {
          doc.fontSize(9).fillColor('#1F2937').text(`• ${line}`);
        }
        if (section.lines.length > 80) {
          doc
            .fontSize(8)
            .fillColor('#6B7280')
            .text(`... (${section.lines.length - 80} additional rows omitted in PDF; export Excel for full dataset)`);
        }
      }
      doc.moveDown(0.6);
    }

    if (params.disclaimer) {
      doc.moveDown(0.4);
      doc.fontSize(8).fillColor('#6B7280').text(params.disclaimer);
    }

    doc.end();
  });
}
