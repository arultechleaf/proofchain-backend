import { createHash } from 'crypto';
import PDFDocument from 'pdfkit';
import ExcelJS from 'exceljs';

export interface ExportTable {
  title: string;
  columns: Array<{ key: string; header: string; width?: number }>;
  rows: Array<Record<string, unknown>>;
}

export interface ExportDoc {
  title: string;
  subtitle?: string;
  /** Plain-text paragraphs, e.g. an AI summary. */
  sections?: Array<{ heading: string; body: string | string[]; aiGenerated?: boolean }>;
  tables?: ExportTable[];
}

const AI_LABEL = 'AI-generated content. Review before relying on it. It is not a verified fact or a cryptographic verification.';

function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 16).replace('T', ' ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function renderPdf(doc: ExportDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    pdf.fontSize(18).text(doc.title);
    pdf.fontSize(9).fillColor('#666').text(doc.subtitle ?? `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by ProofChain`);
    pdf.fillColor('#000').moveDown();

    for (const s of doc.sections ?? []) {
      pdf.fontSize(13).text(s.heading);
      if (s.aiGenerated) pdf.fontSize(8).fillColor('#a15c00').text(AI_LABEL).fillColor('#000');
      pdf.fontSize(10);
      for (const p of Array.isArray(s.body) ? s.body : [s.body]) pdf.text(Array.isArray(s.body) ? `• ${p}` : p, { paragraphGap: 4 });
      pdf.moveDown();
    }

    const usable = pdf.page.width - 80;
    for (const t of doc.tables ?? []) {
      pdf.fontSize(13).text(t.title).moveDown(0.3);
      const totalW = t.columns.reduce((s, c) => s + (c.width ?? 1), 0);
      const widths = t.columns.map((c) => ((c.width ?? 1) / totalW) * usable);
      const drawRow = (vals: string[], bold: boolean) => {
        const y = pdf.y;
        let h = 0;
        pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
        vals.forEach((v, i) => {
          h = Math.max(h, pdf.heightOfString(v, { width: widths[i] - 4 }));
        });
        if (y + h > pdf.page.height - 50) {
          pdf.addPage();
          return drawRow(vals, bold);
        }
        let x = 40;
        vals.forEach((v, i) => {
          pdf.text(v, x + 2, y, { width: widths[i] - 4 });
          x += widths[i];
        });
        pdf.y = y + h + 3;
        pdf.x = 40;
      };
      drawRow(t.columns.map((c) => c.header), true);
      if (!t.rows.length) drawRow(['No records', ...t.columns.slice(1).map(() => '')], false);
      for (const r of t.rows) drawRow(t.columns.map((c) => cell(r[c.key])), false);
      pdf.font('Helvetica').moveDown();
    }
    pdf.end();
  });
}

export async function renderXlsx(doc: ExportDoc): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ProofChain';
  if (doc.sections?.length) {
    const ws = wb.addWorksheet('Summary');
    ws.columns = [{ width: 110 }];
    ws.addRow([doc.title]).font = { bold: true, size: 14 };
    for (const s of doc.sections) {
      ws.addRow([]);
      ws.addRow([s.heading]).font = { bold: true };
      if (s.aiGenerated) ws.addRow([AI_LABEL]).font = { italic: true, color: { argb: 'FFA15C00' } };
      for (const p of Array.isArray(s.body) ? s.body : [s.body]) ws.addRow([p]).alignment = { wrapText: true };
    }
  }
  for (const t of doc.tables ?? []) {
    const ws = wb.addWorksheet(t.title.replace(/[\\/*?:[\]]/g, '').slice(0, 31) || 'Data');
    ws.columns = t.columns.map((c) => ({ header: c.header, key: c.key, width: Math.max(12, (c.width ?? 1) * 14) }));
    ws.getRow(1).font = { bold: true };
    for (const r of t.rows) ws.addRow(Object.fromEntries(t.columns.map((c) => [c.key, r[c.key] instanceof Date || typeof r[c.key] !== 'object' ? r[c.key] : cell(r[c.key])])));
  }
  if (!wb.worksheets.length) wb.addWorksheet('Empty');
  return Buffer.from(await wb.xlsx.writeBuffer());
}
