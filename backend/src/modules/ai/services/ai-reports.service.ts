import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { Repository } from 'typeorm';
import { AuthUser, assertAccess, readScope } from '../../../common/tenant';
import { AuditService } from '../../audit/services/audit.service';
import { AiService } from './ai.service';
import { AiQueueService } from './ai-queue.service';
import { AiDocument, AiDocumentAnalysis, AiTask } from '../models/ai.entities';
import { ExportDoc, ExportTable, renderPdf, renderXlsx, sha256 } from '../utils/export.util';
import { PROMPTS } from '../constants/prompts';
import { AiDataService, lastDays } from './ai-data.service';

export const REPORT_TYPES = ['customers', 'payments', 'subscriptions', 'documents', 'approvals', 'business'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
export const REPORT_FORMATS = ['pdf', 'xlsx'] as const;

function actor(task: AiTask): AuthUser {
  return task.companyId === null
    ? { id: task.userId ?? 0, email: '', role: 'admin', companyId: null, name: 'system' }
    : { id: task.userId ?? 0, email: '', role: 'manager', companyId: task.companyId, name: 'system' };
}

const col = (key: string, header: string, width = 1) => ({ key, header, width });

@Injectable()
export class AiReportsService implements OnModuleInit {
  private readonly dir: string;

  constructor(
    @InjectRepository(AiTask) private readonly tasks: Repository<AiTask>,
    @InjectRepository(AiDocument) private readonly docs: Repository<AiDocument>,
    @InjectRepository(AiDocumentAnalysis) private readonly analyses: Repository<AiDocumentAnalysis>,
    private readonly data: AiDataService,
    private readonly ai: AiService,
    private readonly queue: AiQueueService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.dir = resolve(config.get<string>('AI_REPORTS_DIR') || join(process.cwd(), 'uploads', 'ai-reports'));
  }

  onModuleInit() {
    this.queue.register('report', (t) => this.generate(t));
  }

  request(user: AuthUser, dto: { type: string; format: string; days?: number; aiSummary?: boolean }) {
    if (!REPORT_TYPES.includes(dto.type as ReportType)) throw new BadRequestException('Unknown report type');
    if (!REPORT_FORMATS.includes(dto.format as 'pdf')) throw new BadRequestException('Format must be pdf or xlsx');
    return this.queue.enqueue('report', { type: dto.type, format: dto.format, days: Math.min(Math.max(dto.days ?? 30, 1), 365), aiSummary: dto.aiSummary !== false }, { companyId: readScope(user) ?? null, userId: user.id });
  }

  async list(user: AuthUser) {
    const qb = this.tasks.createQueryBuilder('t').where("t.type = 'report'").orderBy('t.createdAt', 'DESC').take(100);
    const scope = readScope(user);
    if (scope !== undefined) qb.andWhere('t.companyId = :scope', { scope });
    return qb.getMany();
  }

  async download(user: AuthUser, taskId: number) {
    const task = await this.tasks.findOne({ where: { id: taskId, type: 'report' } });
    if (!task || task.status !== 'completed') throw new NotFoundException('Report not found or not ready');
    if (task.companyId !== null) assertAccess(task.companyId, user, 'Report');
    else if (readScope(user) !== undefined) throw new NotFoundException('Report not found');
    const r = task.result as { file: string; fileName: string; sha256: string; format: string };
    const buffer = await readFile(join(this.dir, r.file)).catch(() => null);
    if (!buffer) throw new NotFoundException('The report file is no longer available. Generate it again.');
    if (sha256(buffer) !== r.sha256) throw new BadRequestException('The report file does not match its recorded hash');
    await this.audit.log({ actorId: user.id, action: 'ai.report.download', resourceType: 'ai_task', resourceId: task.id });
    return { buffer, fileName: r.fileName, format: r.format, sha256: r.sha256 };
  }

  private async tables(user: AuthUser, type: ReportType, days: number): Promise<{ facts: Record<string, unknown>; tables: ExportTable[] }> {
    const range = lastDays(days);
    const from = range.from.toISOString().slice(0, 10);
    switch (type) {
      case 'customers': {
        const act = await this.data.customerActivity(user);
        return {
          facts: { customers: act.length, newCustomers: await this.data.customerCount(user, range), outstandingTotal: act.reduce((s, c) => s + c.outstanding, 0) },
          tables: [{ title: 'Customers', columns: [col('id', 'ID'), col('name', 'Name', 3), col('lastInvoice', 'Last invoice', 2), col('lastPayment', 'Last payment', 2), col('outstanding', 'Outstanding (INR)', 2)], rows: act }],
        };
      }
      case 'payments': {
        const [stats, rows] = await Promise.all([this.data.paymentStats(user, range), this.data.payments(user, { from, limit: 50 })]);
        return {
          facts: stats,
          tables: [{ title: 'Recent payments (latest 50)', columns: [col('paymentDate', 'Date', 2), col('party', 'Party', 3), col('direction', 'In/Out'), col('amount', 'Amount (INR)', 2), col('method', 'Method', 2), col('reference', 'Reference', 2)], rows: rows.map((p) => ({ ...p, party: p.party?.name ?? '' })) }],
        };
      }
      case 'subscriptions': {
        const [stats, rows] = await Promise.all([this.data.subscriptionStats(user, range), this.data.subscriptions(user, { limit: 50 })]);
        return {
          facts: stats,
          tables: [
            { title: 'By plan', columns: [col('plan', 'Plan', 3), col('count', 'New'), col('revenue', 'Revenue (INR)', 2)], rows: stats.byPlan },
            { title: 'Subscriptions (latest 50)', columns: [col('userName', 'User', 3), col('planName', 'Plan', 2), col('finalPrice', 'Paid (INR)'), col('startAt', 'Start', 2), col('endAt', 'End', 2), col('status', 'Status')], rows },
          ],
        };
      }
      case 'documents': {
        const qb = this.docs.createQueryBuilder('d').where('d.createdAt >= :f', { f: range.from }).orderBy('d.createdAt', 'DESC').take(200);
        const scope = readScope(user);
        if (scope !== undefined) qb.andWhere('d.companyId = :scope', { scope });
        const docs = await qb.getMany();
        const an = docs.length ? await this.analyses.createQueryBuilder('a').where('a.documentId IN (:...ids)', { ids: docs.map((d) => d.id) }).getMany() : [];
        const deliveries = await this.data.recentDeliveries(user, { limit: 50 });
        return {
          facts: { documents: docs.length, analysed: new Set(an.map((a) => a.documentId)).size, highRisk: an.filter((a) => a.riskLevel === 'high').length, deliveries: await this.data.deliveryStats(user, range) },
          tables: [
            { title: 'Uploaded documents', columns: [col('id', 'ID'), col('title', 'Title', 3), col('version', 'Ver'), col('sha256', 'SHA-256', 4), col('risk', 'AI risk'), col('createdAt', 'Uploaded', 2)], rows: docs.map((d) => ({ ...d, risk: an.filter((a) => a.documentId === d.id).pop()?.riskLevel ?? '' })) },
            { title: 'Delivery documents (blockchain)', columns: [col('deliveryReference', 'Reference', 2), col('description', 'Description', 3), col('status', 'Status'), col('blockchainStatus', 'Blockchain', 2), col('createdAt', 'Created', 2)], rows: deliveries as unknown as Array<Record<string, unknown>> },
          ],
        };
      }
      case 'approvals': {
        const [stats, pending] = await Promise.all([this.data.approvalStats(user, range), this.data.pendingApprovals(user, { limit: 50 })]);
        return {
          facts: stats,
          tables: [{ title: 'Pending approvals', columns: [col('deliveryReference', 'Reference', 2), col('description', 'Description', 4), col('quantity', 'Qty'), col('waitingDays', 'Days waiting'), col('createdAt', 'Created', 2)], rows: pending }],
        };
      }
      case 'business': {
        const [snap, months] = await Promise.all([this.data.businessSnapshot(user, range), this.data.revenueByMonth(user, 12)]);
        return {
          facts: snap,
          tables: [{ title: 'Revenue by month', columns: [col('month', 'Month'), col('invoices', 'Invoices'), col('sales', 'Sales (INR)', 2), col('collected', 'Collected (INR)', 2)], rows: months }],
        };
      }
    }
  }

  private async generate(task: AiTask) {
    const type = String(task.input?.type) as ReportType;
    const format = String(task.input?.format) === 'xlsx' ? 'xlsx' : 'pdf';
    const days = Number(task.input?.days) || 30;
    const user = actor(task);
    const { facts, tables } = await this.tables(user, type, days);

    const flat = Object.entries(facts).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
    const doc: ExportDoc = {
      title: `${type.replace(/^\w/, (c) => c.toUpperCase())} report — last ${days} days`,
      sections: [{ heading: 'Key figures (computed from ProofChain data)', body: flat }],
      tables,
    };
    if (task.input?.aiSummary) {
      const { data } = await this.ai.completeJson<{ summary?: string; highlights?: string[] }>({ user, feature: 'reports' }, {
        messages: [{ role: 'system', content: PROMPTS.report }, { role: 'user', content: `Report: ${type}, last ${days} days.\nFigures: ${JSON.stringify(facts)}` }],
        temperature: 0.2,
      });
      const highlights = Array.isArray(data.highlights) ? data.highlights.filter((h) => typeof h === 'string').slice(0, 5) : [];
      doc.sections!.unshift({ heading: 'Executive summary', body: [typeof data.summary === 'string' ? data.summary : '', ...highlights.map((h) => `• ${h}`)].filter(Boolean), aiGenerated: true });
    }

    const buffer = format === 'pdf' ? await renderPdf(doc) : await renderXlsx(doc);
    const hash = sha256(buffer);
    const folder = String(task.companyId ?? 'all');
    const file = join(folder, `report-${task.id}.${format}`);
    await mkdir(join(this.dir, folder), { recursive: true });
    await writeFile(join(this.dir, file), buffer);
    // The hash is the audit fingerprint of the finalized report; nothing confidential goes on-chain.
    await this.audit.log({ actorId: task.userId ?? undefined, action: 'ai.report.generate', resourceType: 'ai_task', resourceId: task.id, details: { type, format, sha256: hash } });
    return { file, fileName: `proofchain-${type}-report-${new Date().toISOString().slice(0, 10)}.${format}`, sha256: hash, format, type, bytes: buffer.length };
  }
}
