import { Global, Module } from '@nestjs/common';
import { AiEventsService } from './services/ai-events.service';

/** Global so existing modules can publish AI events without importing the whole AI module (no circular imports). */
@Global()
@Module({
  providers: [AiEventsService],
  exports: [AiEventsService],
})
export class AiEventsModule {}
