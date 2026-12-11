import { Injectable, Logger } from '@nestjs/common';
import { AiEventName } from '../models/ai.entities';

export interface AiEvent {
  name: AiEventName;
  companyId: number | null;
  /** User the event is about (e.g. the subscriber or uploader), if any. */
  userId?: number | null;
  /** Ids and small values only — never credentials, card data or document contents. */
  payload: Record<string, string | number | boolean | null>;
}

type Listener = (event: AiEvent) => Promise<void>;

/**
 * In-app event bus. Existing modules call publish() after their own business logic has succeeded
 * (e.g. after Razorpay signature verification). Publishing never throws and never blocks the caller.
 */
@Injectable()
export class AiEventsService {
  private readonly logger = new Logger(AiEventsService.name);
  private listener: Listener | null = null;

  setListener(listener: Listener) {
    this.listener = listener;
  }

  publish(event: AiEvent): void {
    if (!this.listener) return;
    setImmediate(() => {
      this.listener!(event).catch((e) => this.logger.warn(`AI event ${event.name} not handled: ${(e as Error).message}`));
    });
  }
}
