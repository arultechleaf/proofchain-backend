import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue, Worker } from 'bullmq';
import { In, Repository } from 'typeorm';
import { AiTask, AiTaskType } from '../models/ai.entities';

export type AiTaskHandler = (task: AiTask) => Promise<Record<string, unknown>>;

const QUEUE_NAME = 'proofchain-ai';

/**
 * Background jobs for AI work. Every job is an ai_tasks row (status, result, error).
 * With REDIS_HOST set, jobs go through BullMQ; the worker runs in this process unless AI_WORKER_ENABLED=false
 * (then run a separate process with AI_WORKER_ENABLED=true). Without Redis, jobs run in-process, one at a time per slot.
 */
@Injectable()
export class AiQueueService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AiQueueService.name);
  private readonly handlers = new Map<AiTaskType, AiTaskHandler>();
  private queue: Queue | null = null;
  private worker: Worker | null = null;
  private running = 0;
  private readonly pending: number[] = [];

  constructor(
    @InjectRepository(AiTask) private readonly tasks: Repository<AiTask>,
    private readonly config: ConfigService,
  ) {}

  register(type: AiTaskType, handler: AiTaskHandler) {
    this.handlers.set(type, handler);
  }

  mode(): 'bullmq' | 'in-process' {
    return this.queue ? 'bullmq' : 'in-process';
  }

  async onModuleInit() {
    const host = this.config.get<string>('REDIS_HOST');
    if (host) {
      const connection = {
        host,
        port: Number(this.config.get('REDIS_PORT', 6379)),
        password: this.config.get<string>('REDIS_PASSWORD') || undefined,
        tls: this.config.get<string>('REDIS_TLS', 'false') === 'true' ? {} : undefined,
        maxRetriesPerRequest: null,
      };
      this.queue = new Queue(QUEUE_NAME, { connection });
      if (this.config.get<string>('AI_WORKER_ENABLED', 'true') === 'true') {
        this.worker = new Worker(QUEUE_NAME, async (job) => this.execute(Number(job.data.taskId)), {
          connection,
          concurrency: this.concurrency(),
        });
        this.worker.on('error', (e) => this.logger.error(`AI worker error: ${e.message}`));
      }
      this.logger.log(`AI queue: BullMQ on ${host} (worker ${this.worker ? 'on' : 'off'})`);
    } else {
      this.logger.log('AI queue: in-process (set REDIS_HOST to use BullMQ)');
      // Tasks left queued by a restart are picked up again.
      setTimeout(() => void this.resumeQueued(), 5000).unref?.();
    }
  }

  async onApplicationShutdown() {
    await this.worker?.close().catch(() => undefined);
    await this.queue?.close().catch(() => undefined);
  }

  /** Saves the task and schedules it. Returns the saved row (status "queued"). */
  async enqueue(type: AiTaskType, input: Record<string, unknown>, owner: { companyId: number | null; userId: number | null }) {
    if (!this.handlers.has(type)) throw new Error(`No AI task handler for ${type}`);
    const task = await this.tasks.save(this.tasks.create({ type, input, status: 'queued', ...owner }));
    if (this.queue) {
      await this.queue.add(type, { taskId: task.id }, { attempts: 2, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 500, removeOnFail: 1000 });
    } else {
      this.pending.push(task.id);
      this.drain();
    }
    return task;
  }

  private concurrency() {
    return Math.max(1, Number(this.config.get('AI_WORKER_CONCURRENCY', 2)));
  }

  private drain() {
    while (this.running < this.concurrency() && this.pending.length) {
      const id = this.pending.shift()!;
      this.running++;
      void this.execute(id)
        .catch(() => undefined)
        .finally(() => {
          this.running--;
          this.drain();
        });
    }
  }

  private async resumeQueued() {
    try {
      const left = await this.tasks.find({ where: { status: In(['queued', 'running']) }, select: { id: true }, take: 100 });
      for (const t of left) this.pending.push(t.id);
      if (left.length) this.logger.log(`Resuming ${left.length} AI task(s)`);
      this.drain();
    } catch (e) {
      this.logger.warn(`Could not resume AI tasks: ${(e as Error).message}`);
    }
  }

  /** Runs one task and records the outcome. Rethrows so BullMQ can retry. */
  async execute(taskId: number): Promise<void> {
    const task = await this.tasks.findOne({ where: { id: taskId } });
    if (!task || task.status === 'completed') return;
    const handler = this.handlers.get(task.type);
    task.status = 'running';
    task.attempts += 1;
    task.startedAt = new Date();
    task.error = null;
    await this.tasks.save(task);
    try {
      if (!handler) throw new Error(`No handler for ${task.type}`);
      task.result = await handler(task);
      task.status = 'completed';
    } catch (e) {
      task.status = 'failed';
      task.error = ((e as Error).message || 'Task failed').slice(0, 1000);
      this.logger.warn(`AI task ${task.id} (${task.type}) failed: ${task.error}`);
    }
    task.finishedAt = new Date();
    await this.tasks.save(task);
    if (task.status === 'failed' && this.queue) throw new Error(task.error ?? 'failed');
  }
}
