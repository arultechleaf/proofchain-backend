import {
  Controller, DefaultValuePipe, Get, NotFoundException, Param, ParseIntPipe, Query, Req, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ScreenGuard } from '../../auth/guards/screen.guard';
import { Screen } from '../../auth/decorators/screen.decorator';
import { AuthUser, assertAccess, readScope } from '../../../common/tenant';
import { AiService } from '../services/ai.service';
import { AiApproval, AiInsight, AiPrediction, AiTask } from '../models/ai.entities';
import { AiQueueService } from '../services/ai-queue.service';

@ApiTags('ai')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, ScreenGuard)
@Controller('ai')
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly queue: AiQueueService,
    @InjectRepository(AiTask) private readonly tasks: Repository<AiTask>,
    @InjectRepository(AiApproval) private readonly approvals: Repository<AiApproval>,
    @InjectRepository(AiInsight) private readonly insights: Repository<AiInsight>,
    @InjectRepository(AiPrediction) private readonly predictions: Repository<AiPrediction>,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Whether AI features are enabled and which provider/model is used' })
  health() {
    return { data: { ...this.ai.status(), queue: this.queue.mode() } };
  }

  @Get('usage')
  @Screen('ai_dashboard')
  @ApiOperation({ summary: 'AI calls and tokens by feature (own organization; admins see all)' })
  async usage(@Req() req, @Query('days', new DefaultValuePipe(30), ParseIntPipe) days: number) {
    const safeDays = Math.min(Math.max(days, 1), 365);
    return { data: await this.ai.usageSummary(req.user, safeDays) };
  }

  @Get('dashboard')
  @Screen('ai_dashboard')
  @ApiOperation({ summary: 'AI overview: usage, tasks, pending approvals, latest insights, top risks' })
  async dashboard(@Req() req) {
    const user: AuthUser = req.user;
    const scope = readScope(user);
    const where = scope === undefined ? {} : { companyId: scope };
    const taskQb = this.tasks.createQueryBuilder('t').select('t.status', 'status').addSelect('COUNT(*)', 'count')
      .where('t.createdAt >= :since', { since: new Date(Date.now() - 30 * 86400_000) }).groupBy('t.status');
    if (scope !== undefined) taskQb.andWhere('t.companyId = :scope', { scope });
    const [usage, tasks, pendingApprovals, insights, risks] = await Promise.all([
      this.ai.usageSummary(user, 30),
      taskQb.getRawMany(),
      this.approvals.count({ where: { ...where, status: 'pending' } }),
      this.insights.find({ where, order: { createdAt: 'DESC' }, take: 5 }),
      this.predictions.find({ where: { ...where, level: 'high' }, order: { score: 'DESC' }, take: 8 }),
    ]);
    return {
      data: {
        status: { ...this.ai.status(), queue: this.queue.mode() },
        usage,
        tasks: Object.fromEntries(tasks.map((t) => [t.status, Number(t.count)])),
        pendingApprovals,
        insights,
        risks,
      },
    };
  }

  @Get('tasks')
  @Screen('ai_dashboard')
  @ApiOperation({ summary: 'AI task history' })
  async taskList(@Req() req, @Query('type') type?: string, @Query('status') status?: string) {
    const qb = this.tasks.createQueryBuilder('t').orderBy('t.createdAt', 'DESC').take(200);
    const scope = readScope(req.user);
    if (scope !== undefined) qb.where('t.companyId = :scope', { scope });
    if (type) qb.andWhere('t.type = :type', { type });
    if (status) qb.andWhere('t.status = :status', { status });
    return { data: await qb.getMany() };
  }

  @Get('tasks/:id')
  @ApiOperation({ summary: 'One task (poll this for status)' })
  async task(@Req() req, @Param('id', ParseIntPipe) id: number) {
    const t = await this.tasks.findOne({ where: { id } });
    if (!t) throw new NotFoundException('Task not found');
    if (t.companyId !== null) assertAccess(t.companyId, req.user, 'Task');
    else if (readScope(req.user) !== undefined && t.userId !== req.user.id) throw new NotFoundException('Task not found');
    return { data: t };
  }
}
