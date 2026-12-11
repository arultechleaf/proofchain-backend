import { BadRequestException, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThanOrEqual, Repository } from 'typeorm';
import { AuthUser, readScope } from '../../../common/tenant';
import { Company } from '../../companies/models/company.entity';
import { AiService } from './ai.service';
import { AiQueueService } from './ai-queue.service';
import { AiInsight, AiPrediction, AiTask, AiWorkflowLog } from '../models/ai.entities';
import { PROMPTS } from '../constants/prompts';
import { AiDataService, DateRange, lastDays } from './ai-data.service';

export const INSIGHT_KINDS = [
  'daily_summary', 'monthly_revenue', 'customer_activity', 'subscription_performance', 'payment_performance', 'business_insights',
] as const;
export type InsightKind = (typeof INSIGHT_KINDS)[number];

export const PREDICTION_KINDS = [
  'renewal_risk', 'customer_inactivity', 'payment_failures', 'approval_delay', 'workflow_bottleneck', 'business_trend',
] as const;

type Scored = Omit<AiPrediction, 'id' | 'createdAt' | 'explanation' | 'companyId'> & { label: string };

function level(score: number): 'low' | 'medium' | 'high' {
  return score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low';
}
function daysSince(d: string | Date | null | undefined) {
  if (!d) return null;
  return Math.floor((Date.now() - new Date(d).getTime()) / 86400_000);
}
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/** A user acting for one organization (or all, for admins) — used for background jobs. */
function actor(task: AiTask): AuthUser {
  return task.companyId === null
    ? { id: task.userId ?? 0, email: '', role: 'admin', companyId: null, name: 'system' }
    : { id: task.userId ?? 0, email: '', role: 'manager', companyId: task.companyId, name: 'system' };
}

@Injectable()
export class AnalyticsService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AnalyticsService.name);
  private timer: NodeJS.Timeout | null = null;
  private lastDailyRun = '';

  constructor(
    @InjectRepository(AiInsight) private readonly insights: Repository<AiInsight>,
    @InjectRepository(AiPrediction) private readonly predictions: Repository<AiPrediction>,
    @InjectRepository(AiWorkflowLog) private readonly wfLogs: Repository<AiWorkflowLog>,
    @InjectRepository(Company) private readonly companies: Repository<Company>,
    private readonly data: AiDataService,
    private readonly ai: AiService,
    private readonly queue: AiQueueService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    this.queue.register('analytics', (t) => this.runInsight(t));
    this.queue.register('predictions', (t) => this.runPredictions(t));
    // Daily summary for every organization at AI_DAILY_SUMMARY_HOUR (UTC). Unset = off.
    const hour = this.config.get<string>('AI_DAILY_SUMMARY_HOUR');
    if (hour !== undefined && hour !== '' && this.config.get<string>('AI_ENABLED') === 'true') {
      this.timer = setInterval(() => void this.dailyTick(Number(hour)), 15 * 60_000);
      this.timer.unref?.();
    }
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async dailyTick(hour: number) {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    if (now.getUTCHours() !== hour || this.lastDailyRun === today) return;
    this.lastDailyRun = today;
    const list = await this.companies.find({ select: { id: true } });
    for (const c of list) {
      await this.queue.enqueue('analytics', { kind: 'daily_summary' }, { companyId: c.id, userId: null }).catch((e) => this.logger.warn(e.message));
    }
  }

  /* ── Facts (no AI) ── */

  async metrics(user: AuthUser, days: number) {
    const range = lastDays(days);
    const [snapshot, revenue] = await Promise.all([this.data.businessSnapshot(user, range), this.data.revenueByMonth(user, 12)]);
    return { ...snapshot, revenueByMonth: revenue };
  }

  /* ── Insights ── */

  request(user: AuthUser, kind: string, days?: number) {
    if (!INSIGHT_KINDS.includes(kind as InsightKind)) throw new BadRequestException('Unknown insight type');
    return this.queue.enqueue('analytics', { kind, days: days ?? null }, { companyId: readScope(user) ?? null, userId: user.id });
  }

  private async factsFor(user: AuthUser, kind: InsightKind, range: DateRange): Promise<Record<string, unknown>> {
    switch (kind) {
      case 'daily_summary':
        return this.data.businessSnapshot(user, range);
      case 'monthly_revenue':
        return { months: await this.data.revenueByMonth(user, 12) };
      case 'customer_activity': {
        const act = await this.data.customerActivity(user);
        const buckets = { activeLast30: 0, quiet31to90: 0, inactiveOver90: 0, neverBilled: 0 };
        for (const c of act) {
          const d = daysSince(c.lastInvoice ?? c.lastPayment);
          if (d === null) buckets.neverBilled++;
          else if (d <= 30) buckets.activeLast30++;
          else if (d <= 90) buckets.quiet31to90++;
          else buckets.inactiveOver90++;
        }
        const topOutstanding = [...act].sort((a, b) => b.outstanding - a.outstanding).slice(0, 10).map((c) => ({ name: c.name, outstanding: c.outstanding }));
        return { totalCustomers: act.length, newCustomers: await this.data.customerCount(user, range), ...buckets, topOutstanding };
      }
      case 'subscription_performance':
        return this.data.subscriptionStats(user, range);
      case 'payment_performance':
        return this.data.paymentStats(user, range);
      case 'business_insights':
        return { ...(await this.data.businessSnapshot(user, range)), revenueByMonth: await this.data.revenueByMonth(user, 6) };
    }
  }

  private async runInsight(task: AiTask) {
    const kind = String(task.input?.kind) as InsightKind;
    const days = Number(task.input?.days) || (kind === 'daily_summary' ? 1 : 30);
    const user = actor(task);
    const range = lastDays(Math.min(days, 365));
    const metrics = await this.factsFor(user, kind, range);
    const { data } = await this.ai.completeJson<{ narrative?: string; insights?: string[]; recommendations?: string[] }>(
      { user, feature: 'analytics' },
      {
        messages: [
          { role: 'system', content: PROMPTS.analytics },
          { role: 'user', content: `Report type: ${kind}\nPeriod: ${range.from.toISOString().slice(0, 10)} to ${range.to.toISOString().slice(0, 10)}\nMetrics (INR):\n${JSON.stringify(metrics)}` },
        ],
        temperature: 0.2,
      },
    );
    const strs = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string').slice(0, n).map((s: string) => s.slice(0, 400)) : []);
    const row = await this.insights.save(this.insights.create({
      companyId: task.companyId, createdBy: task.userId, kind,
      title: `${kind.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())} — ${range.to.toISOString().slice(0, 10)}`,
      metrics,
      narrative: [typeof data.narrative === 'string' ? data.narrative.slice(0, 3000) : '', ...strs(data.insights, 6).map((s) => `• ${s}`)].filter(Boolean).join('\n'),
      recommendations: strs(data.recommendations, 5),
      periodStart: range.from, periodEnd: range.to,
    }));
    return { insightId: row.id };
  }

  async listInsights(user: AuthUser, kind?: string) {
    const qb = this.insights.createQueryBuilder('i').orderBy('i.createdAt', 'DESC').take(100);
    const scope = readScope(user);
    if (scope !== undefined) qb.where('i.companyId = :scope', { scope });
    if (kind) qb.andWhere('i.kind = :kind', { kind });
    return qb.getMany();
  }

  /* ── Predictions ── */

  requestPredictions(user: AuthUser) {
    return this.queue.enqueue('predictions', {}, { companyId: readScope(user) ?? null, userId: user.id });
  }

  /** Rule-based scores from database facts. Exported for tests. */
  async score(user: AuthUser): Promise<Scored[]> {
    const out: Scored[] = [];

    for (const s of await this.data.subscriptionRenewalFacts(user)) {
      const daysLeft = Math.ceil((s.endAt.getTime() - Date.now()) / 86400_000);
      let score = daysLeft <= 7 ? 40 : daysLeft <= 30 ? 20 : 0;
      if (s.previous === 0) score += 20;
      if (s.failedPayments > 0) score += Math.min(30, s.failedPayments * 15);
      if (s.manual) score += 10;
      out.push({ kind: 'renewal_risk', subjectType: 'user_subscription', subjectId: s.id, label: `${s.userName} — ${s.planName}`, score: clamp(score), level: level(score), evidence: { daysLeft, previousSubscriptions: s.previous, failedPayments: s.failedPayments, assignedManually: s.manual } });
    }

    for (const c of await this.data.customerActivity(user)) {
      const last = daysSince(c.lastInvoice ?? c.lastPayment);
      const age = daysSince(c.createdAt) ?? 0;
      if (last === null && age < 30) continue;
      const idle = last ?? age;
      let score = idle > 90 ? 80 : idle > 60 ? 60 : idle > 30 ? 40 : 10;
      if (c.outstanding > 0) score += 10;
      out.push({ kind: 'customer_inactivity', subjectType: 'party', subjectId: c.id, label: c.name, score: clamp(score), level: level(score), evidence: { daysSinceLastActivity: idle, lastInvoice: c.lastInvoice, lastPayment: c.lastPayment, outstanding: c.outstanding } });
    }

    const pay = await this.data.paymentStats(user, lastDays(30));
    const subFail = pay.subscriptionPayments.total ? (pay.subscriptionPayments.failed + pay.subscriptionPayments.abandoned) / pay.subscriptionPayments.total : 0;
    const orderFail = pay.online.ordersCreated ? pay.online.unpaidOrders / pay.online.ordersCreated : 0;
    const payScore = clamp(Math.max(subFail, orderFail) * 100);
    out.push({ kind: 'payment_failures', subjectType: null, subjectId: null, label: 'Online payments (30 days)', score: payScore, level: level(payScore), evidence: { online: pay.online, subscriptionPayments: pay.subscriptionPayments } });

    for (const p of await this.data.pendingApprovals(user, { limit: 50 })) {
      const score = p.waitingDays > 7 ? 85 : p.waitingDays > 3 ? 60 : p.waitingDays > 1 ? 40 : 15;
      out.push({ kind: 'approval_delay', subjectType: 'delivery', subjectId: p.id, label: p.deliveryReference, score, level: level(score), evidence: { waitingDays: p.waitingDays, createdAt: p.createdAt } });
    }

    const scope = readScope(user);
    const logs = await this.wfLogs.find({
      where: { createdAt: MoreThanOrEqual(lastDays(30).from), ...(scope !== undefined ? { companyId: scope } : {}) },
      relations: { workflow: true }, take: 2000,
    });
    const byWf = new Map<number, { name: string; total: number; failed: number; stuck: number }>();
    for (const l of logs) {
      const e = byWf.get(l.workflowId) ?? { name: l.workflow?.name ?? `#${l.workflowId}`, total: 0, failed: 0, stuck: 0 };
      e.total++;
      if (l.status === 'failed') e.failed++;
      if (l.status === 'running' && Date.now() - l.createdAt.getTime() > 3600_000) e.stuck++;
      byWf.set(l.workflowId, e);
    }
    for (const [id, e] of byWf) {
      const score = clamp(((e.failed + e.stuck) / e.total) * 100);
      out.push({ kind: 'workflow_bottleneck', subjectType: 'ai_workflow', subjectId: id, label: e.name, score, level: level(score), evidence: e });
    }

    const months = await this.data.revenueByMonth(user, 3);
    if (months.length >= 2) {
      const [prev, cur] = months.slice(-2);
      const change = prev.sales ? ((cur.sales - prev.sales) / prev.sales) * 100 : null;
      const score = change === null ? 0 : clamp(change < 0 ? Math.min(100, -change * 2) : 0);
      out.push({ kind: 'business_trend', subjectType: null, subjectId: null, label: `Sales ${prev.month} → ${cur.month}`, score, level: level(score), evidence: { previous: prev, current: cur, changePercent: change === null ? null : Math.round(change * 10) / 10, note: 'Current month may be incomplete' } });
    }
    return out;
  }

  private async runPredictions(task: AiTask) {
    const user = actor(task);
    const all = await this.score(user);
    // keep the 20 highest per kind
    const keep: Scored[] = [];
    for (const k of PREDICTION_KINDS) keep.push(...all.filter((s) => s.kind === k).sort((a, b) => b.score - a.score).slice(0, 20));

    let explanations: Record<string, string> = {};
    let overview: string | null = null;
    const notable = keep.filter((s) => s.score >= 40).slice(0, 40);
    if (notable.length) {
      const { data } = await this.ai.completeJson<{ overview?: string; explanations?: Record<string, string> }>({ user, feature: 'predictions' }, {
        messages: [
          { role: 'system', content: PROMPTS.predictions },
          { role: 'user', content: JSON.stringify(notable.map((s, i) => ({ id: String(i), kind: s.kind, subject: s.label, score: s.score, evidence: s.evidence }))) },
        ],
        temperature: 0.2,
      });
      overview = typeof data.overview === 'string' ? data.overview.slice(0, 2000) : null;
      explanations = data.explanations && typeof data.explanations === 'object' ? data.explanations : {};
    }
    const scope = task.companyId;
    // a new run replaces the previous predictions of the same scope (null = the all-organizations view)
    await this.predictions.delete({ companyId: scope === null ? IsNull() : scope });
    await this.predictions.save(keep.map((s) => {
      const i = notable.indexOf(s);
      const ex = i >= 0 ? explanations[String(i)] : undefined;
      return this.predictions.create({
        companyId: scope, kind: s.kind, subjectType: s.subjectType, subjectId: s.subjectId, score: s.score, level: s.level,
        evidence: { ...s.evidence, label: s.label }, explanation: typeof ex === 'string' ? ex.slice(0, 500) : null,
      });
    }));
    if (overview) {
      await this.insights.save(this.insights.create({ companyId: scope, createdBy: task.userId, kind: 'predictions_overview', title: `Predictions — ${new Date().toISOString().slice(0, 10)}`, metrics: { counted: keep.length, notable: notable.length }, narrative: overview, recommendations: [] }));
    }
    return { predictions: keep.length, notable: notable.length };
  }

  async listPredictions(user: AuthUser, kind?: string) {
    const qb = this.predictions.createQueryBuilder('p').orderBy('p.score', 'DESC').take(300);
    const scope = readScope(user);
    if (scope !== undefined) qb.where('p.companyId = :scope', { scope });
    if (kind) qb.andWhere('p.kind = :kind', { kind });
    return qb.getMany();
  }
}
