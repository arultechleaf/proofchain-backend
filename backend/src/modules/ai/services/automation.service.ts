import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationShutdown, OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, LessThan, Repository } from 'typeorm';
import { AuthUser, assertAccess, readScope } from '../../../common/tenant';
import { AuditService } from '../../audit/services/audit.service';
import { NotificationsService } from '../../notifications/services/notifications.service';
import { Delivery, DeliveryStatus } from '../../deliveries/models/delivery.entity';
import { AiService } from './ai.service';
import { AiQueueService } from './ai-queue.service';
import {
  AI_EVENTS, AI_STEP_ACTIONS, AiApproval, AiEventName, AiStepAction, AiTask, AiWorkflow, AiWorkflowLog, AiWorkflowStep,
} from '../models/ai.entities';
import { PROMPTS } from '../constants/prompts';
import { DocumentsService } from './documents.service';
import { AiEvent, AiEventsService } from './ai-events.service';
import { CreateWorkflowDto, UpdateWorkflowDto } from '../dto/automation.dto';

/** Actions a human may approve. Each runs through existing services; none touches money, prices, permissions or the chain. */
export const AI_APPROVABLE_ACTIONS = ['send_notification'] as const;

const PENDING_SCAN_MS = 6 * 3600_000;
const PENDING_AFTER_HOURS = 48;

@Injectable()
export class AutomationService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AutomationService.name);
  private timer: NodeJS.Timeout | null = null;
  /** deliveryId -> day it was last reported as pending, so APPROVAL_PENDING fires at most once a day. */
  private readonly pendingReported = new Map<number, string>();

  constructor(
    @InjectRepository(AiWorkflow) private readonly workflows: Repository<AiWorkflow>,
    @InjectRepository(AiWorkflowStep) private readonly steps: Repository<AiWorkflowStep>,
    @InjectRepository(AiWorkflowLog) private readonly logs: Repository<AiWorkflowLog>,
    @InjectRepository(AiApproval) private readonly approvals: Repository<AiApproval>,
    @InjectRepository(Delivery) private readonly deliveries: Repository<Delivery>,
    private readonly events: AiEventsService,
    private readonly queue: AiQueueService,
    private readonly ai: AiService,
    private readonly notifications: NotificationsService,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    this.events.setListener((e) => this.onEvent(e));
    this.queue.register('workflow', (t) => this.runWorkflow(t));
    if (this.config.get<string>('AI_ENABLED', 'false') === 'true') {
      this.timer = setInterval(() => void this.scanPendingApprovals(), PENDING_SCAN_MS);
      this.timer.unref?.();
    }
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /* ── Event handling ── */

  /** Every active workflow for the event (organization-specific and global) gets a log row and a background job. */
  async onEvent(event: AiEvent): Promise<void> {
    const where = event.companyId
      ? [{ event: event.name, isActive: true, companyId: event.companyId }, { event: event.name, isActive: true, companyId: IsNull() }]
      : [{ event: event.name, isActive: true, companyId: IsNull() }];
    const matched = await this.workflows.find({ where });
    for (const wf of matched) {
      const log = await this.logs.save(this.logs.create({
        workflowId: wf.id, companyId: event.companyId, event: event.name, eventPayload: { ...event.payload, userId: event.userId ?? null }, status: 'running',
      }));
      const task = await this.queue.enqueue('workflow', { workflowLogId: log.id }, { companyId: event.companyId, userId: null });
      await this.logs.update({ id: log.id }, { taskId: task.id });
    }
  }

  async scanPendingApprovals() {
    const cutoff = new Date(Date.now() - PENDING_AFTER_HOURS * 3600_000);
    const today = new Date().toISOString().slice(0, 10);
    const stale = await this.deliveries.find({ where: { status: DeliveryStatus.PENDING, createdAt: LessThan(cutoff) }, take: 200 });
    for (const d of stale) {
      if (this.pendingReported.get(d.id) === today) continue;
      this.pendingReported.set(d.id, today);
      this.events.publish({
        name: 'APPROVAL_PENDING', companyId: d.receiverCompanyId,
        payload: { deliveryId: d.id, reference: d.deliveryReference, waitingHours: Math.floor((Date.now() - d.createdAt.getTime()) / 3600_000) },
      });
    }
    return stale.length;
  }

  private async runWorkflow(task: AiTask) {
    const log = await this.logs.findOne({ where: { id: Number(task.input?.workflowLogId) } });
    if (!log) throw new Error('Workflow log not found');
    const steps = await this.steps.find({ where: { workflowId: log.workflowId }, order: { stepOrder: 'ASC' } });
    const results: NonNullable<AiWorkflowLog['stepResults']> = [];
    const ctx: Record<string, unknown> = { summary: null };
    let failed: string | null = null;

    for (const step of steps) {
      try {
        const output = await this.runStep(step, log, ctx);
        results.push({ step: step.stepOrder, action: step.action, ok: true, output });
      } catch (e) {
        failed = (e as Error).message.slice(0, 500);
        results.push({ step: step.stepOrder, action: step.action, ok: false, error: failed });
        if (!step.config?.continueOnError) break;
      }
    }
    log.stepResults = results;
    log.status = failed ? 'failed' : 'completed';
    log.error = failed;
    log.finishedAt = new Date();
    await this.logs.save(log);
    return { workflowLogId: log.id, status: log.status, steps: results.length };
  }

  private async runStep(step: AiWorkflowStep, log: AiWorkflowLog, ctx: Record<string, unknown>): Promise<unknown> {
    const cfg = step.config ?? {};
    const payload = log.eventPayload ?? {};
    switch (step.action) {
      case 'ai_summary': {
        const sys = { id: 0, email: '', role: 'system', companyId: log.companyId, name: 'system' };
        const res = await this.ai.complete({ user: sys, feature: 'automation' }, {
          messages: [
            { role: 'system', content: PROMPTS.eventSummary + (typeof cfg.instruction === 'string' ? `\nExtra instruction: ${cfg.instruction.slice(0, 300)}` : '') },
            { role: 'user', content: `Event: ${log.event}\nData: ${JSON.stringify(payload)}` },
          ],
          maxTokens: 300,
          temperature: 0.3,
        });
        ctx.summary = (res.content ?? '').trim().slice(0, 1000);
        return { summary: ctx.summary, aiGenerated: true };
      }
      case 'notify_users': {
        const message = this.message(cfg, log, ctx);
        const input = { type: 'system' as const, title: this.title(cfg, log), message, link: this.link(log) };
        if (cfg.recipient === 'event_user' && typeof payload.userId === 'number') await this.notifications.notifyUser(payload.userId, input);
        else if (log.companyId) await this.notifications.notifyCompany(log.companyId, input);
        else throw new Error('No recipient for this event');
        return { notified: cfg.recipient === 'event_user' ? 'event_user' : 'organization' };
      }
      case 'request_approval': {
        const approval = await this.approvals.save(this.approvals.create({
          companyId: log.companyId, workflowLogId: log.id, action: 'send_notification',
          title: this.title(cfg, log).slice(0, 200),
          payload: { title: this.title(cfg, log), message: this.message(cfg, log, ctx), link: this.link(log), recipient: cfg.recipient === 'event_user' ? payload.userId ?? null : null },
          status: 'pending',
        }));
        if (log.companyId) {
          await this.notifications.notifyCompany(log.companyId, {
            type: 'system', title: 'AI action waiting for approval', message: approval.title, link: '/ai/automation',
          });
        }
        return { approvalId: approval.id };
      }
      case 'analyze_document': {
        const documentId = Number(payload.documentId);
        if (!documentId || !log.companyId) throw new Error('This event has no document');
        const t = await this.documents.requestAnalysisSystem(documentId, log.companyId);
        return { taskId: t.id };
      }
      default:
        throw new Error(`Unknown action ${step.action}`);
    }
  }

  private title(cfg: Record<string, unknown>, log: AiWorkflowLog) {
    return (typeof cfg.title === 'string' && cfg.title.trim() ? cfg.title : log.event.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())).slice(0, 150);
  }

  private message(cfg: Record<string, unknown>, log: AiWorkflowLog, ctx: Record<string, unknown>) {
    const base = typeof cfg.message === 'string' && cfg.message.trim() ? cfg.message : null;
    const summary = typeof ctx.summary === 'string' && ctx.summary ? `[AI] ${ctx.summary}` : null;
    return (base ?? summary ?? `${log.event}: ${JSON.stringify(log.eventPayload)}`).slice(0, 500);
  }

  private link(log: AiWorkflowLog) {
    const p = log.eventPayload ?? {};
    if (p.deliveryId) return `/deliveries/${p.deliveryId}`;
    if (p.documentId) return `/ai/documents?id=${p.documentId}`;
    if (p.partyId) return `/parties/${p.partyId}`;
    if (p.subscriptionId) return '/subscription';
    return '/ai/automation';
  }

  /* ── Workflow management ── */

  private ownerFilter(user: AuthUser) {
    const scope = readScope(user);
    return scope === undefined ? {} : { companyId: In([scope]) };
  }

  async list(user: AuthUser) {
    const scope = readScope(user);
    const qb = this.workflows.createQueryBuilder('w').orderBy('w.createdAt', 'DESC');
    if (scope !== undefined) qb.where('(w.companyId = :scope OR w.companyId IS NULL)', { scope });
    const rows = await qb.getMany();
    const steps = rows.length ? await this.steps.find({ where: { workflowId: In(rows.map((r) => r.id)) }, order: { stepOrder: 'ASC' } }) : [];
    return rows.map((w) => ({ ...w, steps: steps.filter((s) => s.workflowId === w.id) }));
  }

  private async getEditable(user: AuthUser, id: number) {
    const wf = await this.workflows.findOne({ where: { id } });
    if (!wf) throw new NotFoundException('Workflow not found');
    if (wf.companyId === null) {
      if (user.role !== 'admin') throw new ForbiddenException('Only administrators can change global workflows');
    } else assertAccess(wf.companyId, user, 'Workflow');
    return wf;
  }

  private validate(dto: { event?: string; steps?: Array<{ action: string }> }) {
    if (dto.event && !AI_EVENTS.includes(dto.event as AiEventName)) throw new BadRequestException('Unknown event');
    for (const s of dto.steps ?? []) if (!AI_STEP_ACTIONS.includes(s.action as AiStepAction)) throw new BadRequestException(`Unknown action ${s.action}`);
  }

  async create(user: AuthUser, dto: CreateWorkflowDto) {
    this.validate(dto);
    if (user.role === 'auditor') throw new ForbiddenException('Auditors have read-only access');
    const companyId = dto.global && user.role === 'admin' ? null : user.companyId;
    if (companyId === undefined || (companyId === null && !(dto.global && user.role === 'admin'))) {
      throw new BadRequestException('Your account is not linked to an organization');
    }
    const wf = await this.workflows.save(this.workflows.create({ companyId, name: dto.name, event: dto.event as AiEventName, isActive: dto.isActive ?? true, createdBy: user.id }));
    await this.saveSteps(wf.id, dto.steps);
    await this.audit.log({ actorId: user.id, action: 'ai.workflow.create', resourceType: 'ai_workflow', resourceId: wf.id, details: { event: wf.event, steps: dto.steps.map((s) => s.action) } });
    return (await this.list(user)).find((w) => w.id === wf.id);
  }

  async update(user: AuthUser, id: number, dto: UpdateWorkflowDto) {
    this.validate(dto);
    const wf = await this.getEditable(user, id);
    if (dto.name !== undefined) wf.name = dto.name;
    if (dto.event !== undefined) wf.event = dto.event as AiEventName;
    if (dto.isActive !== undefined) wf.isActive = dto.isActive;
    await this.workflows.save(wf);
    if (dto.steps) await this.saveSteps(wf.id, dto.steps);
    await this.audit.log({ actorId: user.id, action: 'ai.workflow.update', resourceType: 'ai_workflow', resourceId: wf.id, details: { ...dto } as Record<string, unknown> });
    return (await this.list(user)).find((w) => w.id === wf.id);
  }

  async remove(user: AuthUser, id: number) {
    const wf = await this.getEditable(user, id);
    await this.steps.delete({ workflowId: wf.id });
    await this.logs.delete({ workflowId: wf.id });
    await this.workflows.delete({ id: wf.id });
    await this.audit.log({ actorId: user.id, action: 'ai.workflow.delete', resourceType: 'ai_workflow', resourceId: id });
  }

  private async saveSteps(workflowId: number, steps: Array<{ action: string; config?: Record<string, unknown> }>) {
    await this.steps.delete({ workflowId });
    await this.steps.save(steps.map((s, i) => this.steps.create({ workflowId, stepOrder: i + 1, action: s.action as AiStepAction, config: s.config ?? null })));
  }

  async history(user: AuthUser, workflowId?: number) {
    const qb = this.logs.createQueryBuilder('l').leftJoin('l.workflow', 'w').addSelect(['w.id', 'w.name']).orderBy('l.createdAt', 'DESC').take(200);
    const scope = readScope(user);
    if (scope !== undefined) qb.where('l.companyId = :scope', { scope });
    if (workflowId) qb.andWhere('l.workflowId = :wid', { wid: workflowId });
    return qb.getMany();
  }

  /** Run a workflow once with a sample payload, to check its steps. */
  async test(user: AuthUser, id: number) {
    const wf = await this.getEditable(user, id);
    await this.onEventFor(wf, { name: wf.event, companyId: wf.companyId ?? user.companyId ?? null, userId: user.id, payload: { test: true } });
    return { queued: true };
  }

  private async onEventFor(wf: AiWorkflow, event: AiEvent) {
    const log = await this.logs.save(this.logs.create({ workflowId: wf.id, companyId: event.companyId, event: event.name, eventPayload: { ...event.payload, userId: event.userId ?? null }, status: 'running' }));
    const task = await this.queue.enqueue('workflow', { workflowLogId: log.id }, { companyId: event.companyId, userId: event.userId ?? null });
    await this.logs.update({ id: log.id }, { taskId: task.id });
  }

  /* ── Human approvals ── */

  async listApprovals(user: AuthUser, status?: string) {
    const where: Record<string, unknown> = { ...this.ownerFilter(user) };
    if (status) where.status = status;
    return this.approvals.find({ where, order: { createdAt: 'DESC' }, take: 200 });
  }

  async decide(user: AuthUser, id: number, approve: boolean, note?: string) {
    if (user.role === 'auditor') throw new ForbiddenException('Auditors have read-only access');
    const a = await this.approvals.findOne({ where: { id } });
    if (!a) throw new NotFoundException('Approval not found');
    if (a.companyId !== null) assertAccess(a.companyId, user, 'Approval');
    else if (user.role !== 'admin') throw new NotFoundException('Approval not found');
    if (a.status !== 'pending') throw new BadRequestException('This request was already decided');

    // conditional update: two reviewers cannot both act on one request
    const claimed = await this.approvals.update({ id, status: 'pending' }, {
      status: approve ? 'approved' : 'rejected', decidedBy: user.id, decidedAt: new Date(), note: note?.slice(0, 500) ?? null,
    });
    if (!claimed.affected) throw new BadRequestException('This request was already decided');

    if (approve) {
      try {
        await this.execute(a);
        await this.approvals.update({ id }, { status: 'executed' });
      } catch (e) {
        await this.approvals.update({ id }, { status: 'failed', note: `${note ? note + ' | ' : ''}${(e as Error).message}`.slice(0, 500) });
      }
    }
    await this.audit.log({ actorId: user.id, action: approve ? 'ai.approval.approve' : 'ai.approval.reject', resourceType: 'ai_approval', resourceId: id, details: { action: a.action } });
    return this.approvals.findOne({ where: { id } });
  }

  private async execute(a: AiApproval) {
    if (!(AI_APPROVABLE_ACTIONS as readonly string[]).includes(a.action)) throw new Error('Action not allowed');
    const p = a.payload ?? {};
    const input = { type: 'system' as const, title: String(p.title ?? a.title).slice(0, 150), message: String(p.message ?? '').slice(0, 500), link: typeof p.link === 'string' ? p.link : undefined };
    if (typeof p.recipient === 'number') await this.notifications.notifyUser(p.recipient, input);
    else if (a.companyId) await this.notifications.notifyCompany(a.companyId, input);
    else throw new Error('No recipient');
  }
}
