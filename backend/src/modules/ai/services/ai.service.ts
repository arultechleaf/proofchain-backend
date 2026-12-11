import {
  BadGatewayException, HttpException, HttpStatus, Inject, Injectable, Logger, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { AuthUser, readScope } from '../../../common/tenant';
import { AiUsageLog } from '../models/ai-usage-log.entity';
import { PROMPTS } from '../constants/prompts';
import {
  AI_PROVIDER, AiCompletionRequest, AiCompletionResult, AiProvider,
} from '../providers/ai-provider.interface';

export interface AiCallContext {
  user: AuthUser | null;
  feature: string;
}

/** Every AI call in ProofChain goes through here: enable flag, token limits, usage logging and error mapping. */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
    @InjectRepository(AiUsageLog) private readonly usageRepo: Repository<AiUsageLog>,
    private readonly config: ConfigService,
  ) {}

  isEnabled(): boolean {
    return this.config.get<string>('AI_ENABLED', 'false') === 'true' && this.provider.isConfigured();
  }

  maxTokens(): number {
    return Number(this.config.get('AI_MAX_TOKENS', 4000));
  }

  /** Daily token budget per company (0 = unlimited). */
  dailyTokenLimit(): number {
    return Number(this.config.get('AI_DAILY_TOKEN_LIMIT', 200000));
  }

  status() {
    return {
      enabled: this.isEnabled(),
      provider: this.provider.name,
      configured: this.provider.isConfigured(),
      model: this.provider.defaultModel(),
      maxTokens: this.maxTokens(),
      dailyTokenLimit: this.dailyTokenLimit(),
    };
  }

  /** Runs one completion. The base safety prompt is always first. */
  async complete(ctx: AiCallContext, req: AiCompletionRequest): Promise<AiCompletionResult> {
    if (!this.isEnabled()) throw new ServiceUnavailableException('AI features are not enabled on this server');
    await this.assertWithinBudget(ctx);

    const request: AiCompletionRequest = {
      ...req,
      maxTokens: Math.min(req.maxTokens ?? this.maxTokens(), this.maxTokens()),
      messages: [{ role: 'system', content: PROMPTS.base }, ...req.messages],
    };

    const started = Date.now();
    try {
      const result = await this.provider.complete(request);
      await this.recordUsage(ctx, result.model, result.usage, Date.now() - started, null);
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.recordUsage(ctx, request.model || this.provider.defaultModel(), null, Date.now() - started, message);
      this.logger.warn(`AI call failed (${ctx.feature}): ${message}`);
      throw new BadGatewayException('The AI provider could not complete the request. Please try again.');
    }
  }

  /** Completion that must return a JSON object. Throws if the reply is not valid JSON. */
  async completeJson<T = Record<string, unknown>>(ctx: AiCallContext, req: AiCompletionRequest): Promise<{ data: T; result: AiCompletionResult }> {
    const result = await this.complete(ctx, { ...req, json: true });
    try {
      const data = JSON.parse(result.content ?? '');
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
      return { data: data as T, result };
    } catch {
      throw new BadGatewayException('The AI reply was not in the expected format. Please try again.');
    }
  }

  /** Token usage summary, limited to the caller's company (admins see all). */
  async usageSummary(user: AuthUser, days = 30) {
    const since = new Date(Date.now() - days * 86400_000);
    const qb = this.usageRepo
      .createQueryBuilder('u')
      .select('u.feature', 'feature')
      .addSelect('COUNT(*)', 'calls')
      .addSelect('SUM(u.total_tokens)', 'tokens')
      .addSelect("SUM(CASE WHEN u.status = 'error' THEN 1 ELSE 0 END)", 'errors')
      .where('u.created_at >= :since', { since })
      .groupBy('u.feature');
    const scope = readScope(user);
    if (scope !== undefined) qb.andWhere('u.company_id = :scope', { scope });
    const rows = await qb.getRawMany();
    return rows.map((r) => ({
      feature: r.feature,
      calls: Number(r.calls),
      tokens: Number(r.tokens ?? 0),
      errors: Number(r.errors ?? 0),
    }));
  }

  private async assertWithinBudget(ctx: AiCallContext) {
    const limit = this.dailyTokenLimit();
    const companyId = ctx.user?.companyId;
    if (!limit || !companyId) return;
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    const raw = await this.usageRepo
      .createQueryBuilder('u')
      .select('COALESCE(SUM(u.total_tokens), 0)', 'used')
      .where({ companyId, createdAt: MoreThanOrEqual(since) })
      .getRawOne();
    if (Number(raw?.used ?? 0) >= limit) {
      throw new HttpException('Your organization has used today\'s AI allowance. It resets at midnight UTC.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private async recordUsage(
    ctx: AiCallContext,
    model: string,
    usage: AiCompletionResult['usage'] | null,
    latencyMs: number,
    error: string | null,
  ) {
    try {
      await this.usageRepo.save(
        this.usageRepo.create({
          companyId: ctx.user?.companyId ?? null,
          userId: ctx.user?.id ?? null,
          feature: ctx.feature.slice(0, 30),
          provider: this.provider.name,
          model: model.slice(0, 60),
          promptTokens: usage?.promptTokens ?? 0,
          completionTokens: usage?.completionTokens ?? 0,
          totalTokens: usage?.totalTokens ?? 0,
          latencyMs,
          status: error ? 'error' : 'success',
          errorMessage: error ? error.slice(0, 500) : null,
        }),
      );
    } catch (e) {
      // Usage logging must never break the user's request.
      this.logger.error(`Could not record AI usage: ${(e as Error).message}`);
    }
  }
}
