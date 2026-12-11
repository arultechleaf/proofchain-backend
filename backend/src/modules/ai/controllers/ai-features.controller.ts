import {
  Body, Controller, Delete, Get, Header, NotFoundException, Param, ParseIntPipe, Patch, Post, Query, Req, Res, StreamableFile,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ScreenGuard } from '../../auth/guards/screen.guard';
import { Screen } from '../../auth/decorators/screen.decorator';
import { AssistantService } from '../services/assistant.service';
import { DocumentsService, MAX_DOC_BYTES, UploadedDoc } from '../services/documents.service';
import { AnalyticsService } from '../services/analytics.service';
import { AiReportsService } from '../services/ai-reports.service';
import { AutomationService } from '../services/automation.service';
import { CreateWorkflowDto, DecideApprovalDto, UpdateWorkflowDto } from '../dto/automation.dto';
import {
  CompareDocumentsDto, InsightRequestDto, RenameConversationDto, ReportRequestDto, SendMessageDto, UploadDocumentDto,
} from '../dto/ai.dto';

/** Endpoints that call the AI provider are limited per client on top of the global limit. */
const AI_THROTTLE = { default: { limit: 20, ttl: 60_000 } };

function sendFile(res: Response, f: { buffer: Buffer; fileName: string; sha256: string }, type: string) {
  res.set({
    'Content-Type': type,
    'Content-Disposition': `attachment; filename="${f.fileName.replace(/"/g, '')}"`,
    'X-Content-SHA256': f.sha256,
  });
  return new StreamableFile(f.buffer);
}

@ApiTags('ai-assistant')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, ScreenGuard, ThrottlerGuard)
@Screen('ai_assistant')
@Controller('ai/assistant')
export class AiAssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get('conversations')
  @ApiOperation({ summary: 'My AI conversations' })
  async list(@Req() req) {
    return { data: await this.assistant.list(req.user) };
  }

  @Get('conversations/:id')
  async get(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return { data: await this.assistant.get(req.user, id) };
  }

  @Patch('conversations/:id')
  async rename(@Req() req, @Param('id', ParseIntPipe) id: number, @Body() body: RenameConversationDto) {
    return { data: await this.assistant.rename(req.user, id, body.title) };
  }

  @Delete('conversations/:id')
  async remove(@Req() req, @Param('id', ParseIntPipe) id: number) {
    await this.assistant.remove(req.user, id);
    return { data: { deleted: true } };
  }

  @Post('chat')
  @Throttle(AI_THROTTLE)
  @ApiOperation({ summary: 'Send a message; starts a new conversation when conversationId is omitted' })
  async chat(@Req() req, @Body() body: SendMessageDto) {
    return { data: await this.assistant.send(req.user, body.conversationId, body.message) };
  }
}

@ApiTags('ai-documents')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, ScreenGuard, ThrottlerGuard)
@Screen('ai_documents')
@Controller('ai/documents')
export class AiDocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  async list(@Req() req) {
    return { data: await this.documents.list(req.user) };
  }

  @Post()
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_DOC_BYTES } }))
  @ApiOperation({ summary: 'Upload a document (PDF/TXT/CSV/JSON/MD, max 10 MB). Pass documentKey to add a new version.' })
  async upload(@Req() req, @UploadedFile() file: UploadedDoc | undefined, @Body() body: UploadDocumentDto) {
    return { data: await this.documents.upload(req.user, file, body) };
  }

  @Get(':id')
  async get(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return { data: await this.documents.get(req.user, id) };
  }

  @Delete(':id')
  async remove(@Req() req, @Param('id', ParseIntPipe) id: number) {
    await this.documents.remove(req.user, id);
    return { data: { deleted: true } };
  }

  @Post(':id/analyze')
  @Throttle(AI_THROTTLE)
  @ApiOperation({ summary: 'Queue AI analysis; returns the background task' })
  async analyze(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return { data: await this.documents.requestAnalysis(req.user, id) };
  }

  @Post(':id/compare')
  @Throttle(AI_THROTTLE)
  @ApiOperation({ summary: 'Queue an AI comparison with another document/version' })
  async compare(@Req() req, @Param('id', ParseIntPipe) id: number, @Body() body: CompareDocumentsDto) {
    return { data: await this.documents.requestCompare(req.user, id, body.otherId) };
  }

  @Get('analysis/:analysisId/pdf')
  @ApiOperation({ summary: 'Download an analysis as PDF' })
  async pdf(@Req() req, @Param('analysisId', ParseIntPipe) analysisId: number, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.documents.analysisPdf(req.user, analysisId), 'application/pdf');
  }
}

@ApiTags('ai-analytics')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, ScreenGuard, ThrottlerGuard)
@Screen('ai_analytics', { readAlso: ['ai_dashboard'] })
@Controller('ai/analytics')
export class AiAnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('metrics')
  @ApiOperation({ summary: 'Computed business metrics (facts, no AI)' })
  async metrics(@Req() req, @Query('days') days?: string) {
    const d = Math.min(Math.max(Number(days) || 30, 1), 365);
    return { data: await this.analytics.metrics(req.user, d) };
  }

  @Get('insights')
  async insights(@Req() req, @Query('kind') kind?: string) {
    return { data: await this.analytics.listInsights(req.user, kind) };
  }

  @Post('insights')
  @Throttle(AI_THROTTLE)
  @ApiOperation({ summary: 'Queue an AI insight (daily summary, revenue, customers, subscriptions, payments, business)' })
  async request(@Req() req, @Body() body: InsightRequestDto) {
    return { data: await this.analytics.request(req.user, body.kind, body.days) };
  }

  @Get('predictions')
  async predictions(@Req() req, @Query('kind') kind?: string) {
    return { data: await this.analytics.listPredictions(req.user, kind) };
  }

  @Post('predictions')
  @Throttle(AI_THROTTLE)
  @ApiOperation({ summary: 'Recalculate predictions (rule-based scores + AI explanations)' })
  async runPredictions(@Req() req) {
    return { data: await this.analytics.requestPredictions(req.user) };
  }
}

@ApiTags('ai-reports')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, ScreenGuard, ThrottlerGuard)
@Screen('ai_reports')
@Controller('ai/reports')
export class AiReportsController {
  constructor(private readonly reports: AiReportsService) {}

  @Get()
  async list(@Req() req) {
    return { data: await this.reports.list(req.user) };
  }

  @Post()
  @Throttle(AI_THROTTLE)
  @ApiOperation({ summary: 'Queue a PDF/Excel report' })
  async create(@Req() req, @Body() body: ReportRequestDto) {
    return { data: await this.reports.request(req.user, body) };
  }

  @Get(':taskId/download')
  @Header('Cache-Control', 'no-store')
  async download(@Req() req, @Param('taskId', ParseIntPipe) taskId: number, @Res({ passthrough: true }) res: Response) {
    const f = await this.reports.download(req.user, taskId);
    return sendFile(res, f, f.format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  }
}

@ApiTags('ai-automation')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, ScreenGuard)
@Screen('ai_automation')
@Controller('ai/automation')
export class AiAutomationController {
  constructor(private readonly automation: AutomationService) {}

  @Get('workflows')
  async list(@Req() req) {
    return { data: await this.automation.list(req.user) };
  }

  @Post('workflows')
  async create(@Req() req, @Body() body: CreateWorkflowDto) {
    return { data: await this.automation.create(req.user, body) };
  }

  @Patch('workflows/:id')
  async update(@Req() req, @Param('id', ParseIntPipe) id: number, @Body() body: UpdateWorkflowDto) {
    return { data: await this.automation.update(req.user, id, body) };
  }

  @Delete('workflows/:id')
  async remove(@Req() req, @Param('id', ParseIntPipe) id: number) {
    await this.automation.remove(req.user, id);
    return { data: { deleted: true } };
  }

  @Post('workflows/:id/test')
  @ApiOperation({ summary: 'Run the workflow once with a test payload' })
  async test(@Req() req, @Param('id', ParseIntPipe) id: number) {
    return { data: await this.automation.test(req.user, id) };
  }

  @Get('logs')
  async logs(@Req() req, @Query('workflowId') workflowId?: string) {
    return { data: await this.automation.history(req.user, Number(workflowId) || undefined) };
  }

  @Get('approvals')
  async approvals(@Req() req, @Query('status') status?: string) {
    return { data: await this.automation.listApprovals(req.user, status) };
  }

  @Post('approvals/:id/decide')
  @ApiOperation({ summary: 'Approve or reject an AI-proposed action' })
  async decide(@Req() req, @Param('id', ParseIntPipe) id: number, @Body() body: DecideApprovalDto) {
    const row = await this.automation.decide(req.user, id, body.approve, body.note);
    if (!row) throw new NotFoundException();
    return { data: row };
  }
}
