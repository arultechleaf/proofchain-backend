import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { mkdir, readFile, unlink, writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { Repository } from 'typeorm';
import { AuthUser, assertAccess, readScope, writeCompanyId } from '../../../common/tenant';
import { AuditService } from '../../audit/services/audit.service';
import { AiService } from './ai.service';
import { AiQueueService } from './ai-queue.service';
import { AiDocument, AiDocumentAnalysis, AiTask } from '../models/ai.entities';
import { PROMPTS, untrusted } from '../constants/prompts';
import { renderPdf, sha256 } from '../utils/export.util';
import { AiEventsService } from './ai-events.service';
import { AiDataService } from './ai-data.service';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfParse: (data: Buffer) => Promise<{ text: string }> = require('pdf-parse/lib/pdf-parse.js');

export interface UploadedDoc {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

const TEXT_TYPES = ['text/plain', 'text/csv', 'application/json', 'text/markdown'];
const ALLOWED = ['application/pdf', ...TEXT_TYPES];
export const MAX_DOC_BYTES = 10 * 1024 * 1024;
/** Characters of document text sent to the AI. */
const MAX_TEXT = 30000;

type Findings = {
  documentType?: string; summary?: string; extracted?: Record<string, unknown>;
  missingInformation?: string[]; suspiciousItems?: string[]; riskLevel?: string;
  differences?: Array<{ field: string; before: string; after: string }>; suspiciousDifferences?: string[];
};

function risk(v: unknown): 'low' | 'medium' | 'high' | null {
  return v === 'low' || v === 'medium' || v === 'high' ? v : null;
}
function strings(v: unknown, max = 20): string[] {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max).map((s) => s.slice(0, 500)) : [];
}

@Injectable()
export class DocumentsService implements OnModuleInit {
  private readonly dir: string;

  constructor(
    @InjectRepository(AiDocument) private readonly docs: Repository<AiDocument>,
    @InjectRepository(AiDocumentAnalysis) private readonly analyses: Repository<AiDocumentAnalysis>,
    private readonly ai: AiService,
    private readonly queue: AiQueueService,
    private readonly events: AiEventsService,
    private readonly data: AiDataService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.dir = resolve(config.get<string>('AI_DOCS_DIR') || join(process.cwd(), 'uploads', 'ai-docs'));
  }

  onModuleInit() {
    this.queue.register('document_analysis', (t) => this.runAnalysis(t));
    this.queue.register('document_compare', (t) => this.runCompare(t));
  }

  /* ── Files ── */

  async upload(user: AuthUser, file: UploadedDoc | undefined, body: { title?: string; documentKey?: string; deliveryId?: number }) {
    if (!file) throw new BadRequestException('Choose a file to upload');
    if (!ALLOWED.includes(file.mimetype)) throw new BadRequestException('Only PDF, TXT, CSV, JSON or Markdown files can be analysed');
    if (file.size > MAX_DOC_BYTES) throw new BadRequestException('The file is larger than 10 MB');
    const companyId = writeCompanyId(user);

    let documentKey = randomUUID().replace(/-/g, '');
    let version = 1;
    let previous: AiDocument | null = null;
    if (body.documentKey) {
      previous = await this.docs.findOne({ where: { companyId, documentKey: body.documentKey }, order: { version: 'DESC' } });
      if (!previous) throw new NotFoundException('Document not found');
      documentKey = previous.documentKey;
      version = previous.version + 1;
    }
    if (body.deliveryId) {
      const h = await this.data.documentHistory(user, { deliveryId: body.deliveryId });
      if (!h) throw new NotFoundException('Delivery not found');
    }

    const hash = sha256(file.buffer);
    const rel = join(String(companyId), `${documentKey}-v${version}`);
    await mkdir(join(this.dir, String(companyId)), { recursive: true });
    await writeFile(join(this.dir, rel), file.buffer);

    const doc = await this.docs.save(this.docs.create({
      companyId, uploadedBy: user.id, documentKey, version,
      title: (body.title || previous?.title || file.originalname).slice(0, 200),
      fileName: file.originalname.slice(0, 255), mimeType: file.mimetype, sizeBytes: file.size, sha256: hash,
      storagePath: rel, deliveryId: body.deliveryId ?? previous?.deliveryId ?? null,
    }));
    await this.audit.log({ actorId: user.id, action: 'ai.document.upload', resourceType: 'ai_document', resourceId: doc.id, details: { version, sha256: hash } });
    this.events.publish({
      name: version > 1 ? 'DOCUMENT_VERSION_UPDATED' : 'DOCUMENT_UPLOADED',
      companyId, userId: user.id,
      payload: { documentId: doc.id, documentKey, version, title: doc.title, previousDocumentId: previous?.id ?? null },
    });
    return doc;
  }

  async list(user: AuthUser) {
    const qb = this.docs.createQueryBuilder('d').orderBy('d.createdAt', 'DESC').take(200);
    const scope = readScope(user);
    if (scope !== undefined) qb.where('d.companyId = :scope', { scope });
    return qb.getMany();
  }

  async get(user: AuthUser, id: number) {
    const doc = await this.docs.findOne({ where: { id } });
    if (!doc) throw new NotFoundException('Document not found');
    assertAccess(doc.companyId, user, 'Document');
    const [versions, analyses] = await Promise.all([
      this.docs.find({ where: { companyId: doc.companyId, documentKey: doc.documentKey }, order: { version: 'ASC' } }),
      this.analyses.find({ where: { documentId: id }, order: { createdAt: 'DESC' } }),
    ]);
    const proof = doc.deliveryId ? await this.data.documentHistory(user, { deliveryId: doc.deliveryId }) : null;
    return { document: doc, versions, analyses, proof };
  }

  async remove(user: AuthUser, id: number) {
    const doc = await this.docs.findOne({ where: { id } });
    if (!doc) throw new NotFoundException('Document not found');
    assertAccess(doc.companyId, user, 'Document');
    writeCompanyId(user);
    await this.analyses.delete({ documentId: id });
    await this.docs.delete({ id });
    await unlink(join(this.dir, doc.storagePath)).catch(() => undefined);
    await this.audit.log({ actorId: user.id, action: 'ai.document.delete', resourceType: 'ai_document', resourceId: id });
  }

  /* ── Analysis jobs ── */

  async requestAnalysis(user: AuthUser, id: number) {
    const { document } = await this.get(user, id);
    return this.queue.enqueue('document_analysis', { documentId: document.id }, { companyId: document.companyId, userId: user.id });
  }

  /** Used by workflows (no signed-in user). */
  async requestAnalysisSystem(documentId: number, companyId: number) {
    return this.queue.enqueue('document_analysis', { documentId }, { companyId, userId: null });
  }

  async requestCompare(user: AuthUser, id: number, otherId: number) {
    const a = (await this.get(user, id)).document;
    const b = (await this.get(user, otherId)).document;
    if (a.id === b.id) throw new BadRequestException('Choose two different documents');
    return this.queue.enqueue('document_compare', { documentId: a.id, otherId: b.id }, { companyId: a.companyId, userId: user.id });
  }

  private async text(doc: AiDocument): Promise<string> {
    const buf = await readFile(join(this.dir, doc.storagePath)).catch(() => null);
    if (!buf) throw new Error('The stored file is missing. Upload it again.');
    if (sha256(buf) !== doc.sha256) throw new Error('The stored file does not match its recorded SHA-256 hash.');
    if (doc.mimeType === 'application/pdf') {
      const { text } = await pdfParse(buf);
      if (!text.trim()) throw new Error('This PDF has no readable text (it looks like a scan).');
      return text;
    }
    return buf.toString('utf8');
  }

  /** Non-AI facts: hash and the linked delivery's blockchain proof status. */
  private async integrity(doc: AiDocument) {
    const out: Record<string, unknown> = { sha256: doc.sha256, version: doc.version, note: 'File hash computed by ProofChain. AI findings below are not cryptographic verification.' };
    if (doc.deliveryId) {
      const sys = { id: 0, email: '', role: 'admin', companyId: null, name: 'system' };
      const h = await this.data.documentHistory(sys, { deliveryId: doc.deliveryId });
      const last = h?.proofs[h.proofs.length - 1];
      out.delivery = h ? {
        id: h.delivery.id, reference: h.delivery.deliveryReference, status: h.delivery.status,
        blockchainStatus: h.delivery.blockchainStatus, proofVerificationStatus: last?.verificationStatus ?? null,
        transactionHash: last?.blockchainTransaction?.transactionHash ?? null,
      } : null;
    }
    return out;
  }

  private async runAnalysis(task: AiTask) {
    const doc = await this.docs.findOne({ where: { id: Number(task.input?.documentId) } });
    if (!doc) throw new Error('Document not found');
    const text = await this.text(doc);
    const ctxUser = { id: task.userId ?? 0, email: '', role: 'system', companyId: doc.companyId, name: 'system' };
    const { data } = await this.ai.completeJson<Findings>({ user: ctxUser, feature: 'documents' }, {
      messages: [
        { role: 'system', content: PROMPTS.documentAnalysis },
        { role: 'user', content: `File name: ${doc.fileName}\n${untrusted(text, MAX_TEXT)}` },
      ],
      temperature: 0,
    });
    const row = await this.analyses.save(this.analyses.create({
      companyId: doc.companyId, documentId: doc.id, kind: 'analysis', taskId: task.id,
      summary: typeof data.summary === 'string' ? data.summary.slice(0, 2000) : null,
      findings: {
        documentType: typeof data.documentType === 'string' ? data.documentType.slice(0, 80) : null,
        extracted: data.extracted && typeof data.extracted === 'object' ? data.extracted : {},
        missingInformation: strings(data.missingInformation),
        suspiciousItems: strings(data.suspiciousItems),
        truncated: text.length > MAX_TEXT,
      },
      integrity: await this.integrity(doc),
      riskLevel: risk(data.riskLevel),
    }));
    return { analysisId: row.id, documentId: doc.id, riskLevel: row.riskLevel };
  }

  private async runCompare(task: AiTask) {
    const [a, b] = await Promise.all([
      this.docs.findOne({ where: { id: Number(task.input?.documentId) } }),
      this.docs.findOne({ where: { id: Number(task.input?.otherId) } }),
    ]);
    if (!a || !b || a.companyId !== b.companyId) throw new Error('Documents not found');
    const [ta, tb] = await Promise.all([this.text(a), this.text(b)]);
    const ctxUser = { id: task.userId ?? 0, email: '', role: 'system', companyId: a.companyId, name: 'system' };
    const { data } = await this.ai.completeJson<Findings>({ user: ctxUser, feature: 'documents' }, {
      messages: [
        { role: 'system', content: PROMPTS.documentCompare },
        { role: 'user', content: `EARLIER (${b.fileName}, v${b.version}):\n${untrusted(tb, MAX_TEXT / 2)}\n\nLATER (${a.fileName}, v${a.version}):\n${untrusted(ta, MAX_TEXT / 2)}` },
      ],
      temperature: 0,
    });
    const differences = Array.isArray(data.differences)
      ? data.differences.slice(0, 50).map((d) => ({ field: String(d?.field ?? '').slice(0, 100), before: String(d?.before ?? '').slice(0, 300), after: String(d?.after ?? '').slice(0, 300) }))
      : [];
    const row = await this.analyses.save(this.analyses.create({
      companyId: a.companyId, documentId: a.id, comparedDocumentId: b.id, kind: 'comparison', taskId: task.id,
      summary: typeof data.summary === 'string' ? data.summary.slice(0, 2000) : null,
      findings: { differences, suspiciousDifferences: strings(data.suspiciousDifferences), identicalFiles: a.sha256 === b.sha256 },
      integrity: { later: await this.integrity(a), earlier: { sha256: b.sha256, version: b.version } },
      riskLevel: risk(data.riskLevel),
    }));
    return { analysisId: row.id, documentId: a.id, riskLevel: row.riskLevel };
  }

  /* ── Report download ── */

  async analysisPdf(user: AuthUser, analysisId: number) {
    const an = await this.analyses.findOne({ where: { id: analysisId } });
    if (!an) throw new NotFoundException('Analysis not found');
    assertAccess(an.companyId, user, 'Analysis');
    const doc = await this.docs.findOne({ where: { id: an.documentId } });
    const f = (an.findings ?? {}) as Record<string, any>;
    const sections: NonNullable<Parameters<typeof renderPdf>[0]['sections']> = [
      { heading: 'Integrity facts (not AI)', body: Object.entries(an.integrity ?? {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`) },
      { heading: 'Summary', body: an.summary ?? '-', aiGenerated: true },
      { heading: 'Risk level (AI estimate)', body: an.riskLevel ?? 'unknown', aiGenerated: true },
    ];
    if (an.kind === 'analysis') {
      sections.push(
        { heading: 'Extracted information', body: Object.entries(f.extracted ?? {}).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`), aiGenerated: true },
        { heading: 'Missing information', body: f.missingInformation?.length ? f.missingInformation : ['None found'], aiGenerated: true },
        { heading: 'Suspicious items', body: f.suspiciousItems?.length ? f.suspiciousItems : ['None found'], aiGenerated: true },
      );
    } else {
      sections.push({ heading: 'Suspicious differences', body: f.suspiciousDifferences?.length ? f.suspiciousDifferences : ['None found'], aiGenerated: true });
    }
    const buffer = await renderPdf({
      title: `${an.kind === 'analysis' ? 'Document analysis' : 'Version comparison'}: ${doc?.title ?? an.documentId}`,
      sections,
      tables: an.kind === 'comparison'
        ? [{ title: 'Differences (AI-detected)', columns: [{ key: 'field', header: 'Field' }, { key: 'before', header: 'Before', width: 2 }, { key: 'after', header: 'After', width: 2 }], rows: f.differences ?? [] }]
        : [],
    });
    return { buffer, fileName: `analysis-${an.id}.pdf`, sha256: sha256(buffer) };
  }
}
