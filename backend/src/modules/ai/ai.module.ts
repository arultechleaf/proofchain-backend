import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { Delivery } from '../deliveries/models/delivery.entity';
import { Company } from '../companies/models/company.entity';
import { AiController } from './controllers/ai.controller';
import {
  AiAnalyticsController, AiAssistantController, AiAutomationController, AiDocumentsController, AiReportsController,
} from './controllers/ai-features.controller';
import { AiService } from './services/ai.service';
import { AI_ENTITIES } from './models/ai.entities';
import { AiQueueService } from './services/ai-queue.service';
import { AI_PROVIDER } from './providers/ai-provider.interface';
import { OpenAiProvider } from './providers/openai.provider';
import { AiDataService } from './services/ai-data.service';
import { AiToolsService } from './services/ai-tools.service';
import { AssistantService } from './services/assistant.service';
import { DocumentsService } from './services/documents.service';
import { AutomationService } from './services/automation.service';
import { AnalyticsService } from './services/analytics.service';
import { AiReportsService } from './services/ai-reports.service';

export { AI_ENTITIES };

@Module({
  imports: [TypeOrmModule.forFeature([...AI_ENTITIES, Delivery, Company]), AuditModule, NotificationsModule],
  providers: [
    AiService,
    OpenAiProvider,
    // Swap the provider here to use another AI vendor.
    { provide: AI_PROVIDER, useExisting: OpenAiProvider },
    AiQueueService,
    AiDataService,
    AiToolsService,
    AssistantService,
    DocumentsService,
    AutomationService,
    AnalyticsService,
    AiReportsService,
  ],
  controllers: [AiController, AiAssistantController, AiDocumentsController, AiAnalyticsController, AiReportsController, AiAutomationController],
  exports: [AiService],
})
export class AiModule {}
