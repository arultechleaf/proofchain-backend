import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { readFileSync } from 'fs';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging, Messaging } from 'firebase-admin/messaging';
import { In, Repository } from 'typeorm';
import { DeviceToken, PushPlatform } from '../models/device-token.entity';

export interface PushInput {
  type: string;
  title: string;
  message: string;
  link?: string | null;
}

export interface PushResult {
  sent: number;
  failed: number;
}

const APP_NAME = 'proofchain-push';
/** FCM accepts at most 500 tokens per call. */
const BATCH_SIZE = 500;
/** These errors mean the token will never work again, so it is deleted. */
const DEAD_TOKEN = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'];

/**
 * Sends push notifications through Firebase Cloud Messaging. Without Firebase credentials it does
 * nothing, so the rest of the app (including in-app notifications) works the same.
 */
@Injectable()
export class PushService implements OnModuleInit {
  private readonly logger = new Logger(PushService.name);
  private messaging: Messaging | null = null;

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(DeviceToken) private readonly devices: Repository<DeviceToken>,
  ) {}

  onModuleInit() {
    try {
      const account = this.serviceAccount();
      if (!account) {
        this.logger.log('Push notifications are off (set FIREBASE_SERVICE_ACCOUNT or FIREBASE_SERVICE_ACCOUNT_FILE)');
        return;
      }
      const app = getApps().find((a) => a.name === APP_NAME) ?? initializeApp({ credential: cert(account) }, APP_NAME);
      this.messaging = getMessaging(app);
      this.logger.log('Push notifications are on (Firebase Cloud Messaging)');
    } catch {
      // The error text can quote part of the key, so it is not logged.
      this.logger.error('Push notifications are off: the Firebase service account could not be read');
    }
  }

  get enabled(): boolean {
    return this.messaging !== null;
  }

  /** The key is given as JSON, as base64-encoded JSON (easier on hosting), or as a path to the JSON file. */
  private serviceAccount(): Record<string, string> | null {
    const inline = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT')?.trim();
    if (inline) return JSON.parse(inline.startsWith('{') ? inline : Buffer.from(inline, 'base64').toString('utf8'));
    const file = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT_FILE')?.trim();
    return file ? JSON.parse(readFileSync(file, 'utf8')) : null;
  }

  /** Save this browser or phone for the user. If someone else used it before, it moves to this user. */
  async register(userId: number, token: string, platform: PushPlatform): Promise<void> {
    await this.devices.upsert({ userId, token, platform, lastUsedAt: new Date() }, ['token']);
  }

  async unregister(userId: number, token: string): Promise<void> {
    await this.devices.delete({ userId, token });
  }

  /** Push to every device of these users. Never throws: a failed push must not break what triggered it. */
  async sendToUsers(userIds: number[], input: PushInput): Promise<PushResult> {
    const result: PushResult = { sent: 0, failed: 0 };
    if (!this.messaging || !userIds.length) return result;
    try {
      const rows = await this.devices.find({ where: { userId: In(userIds) }, select: { token: true } });
      for (let i = 0; i < rows.length; i += BATCH_SIZE) {
        await this.sendBatch(rows.slice(i, i + BATCH_SIZE).map((r) => r.token), input, result);
      }
    } catch (err) {
      this.logger.warn(`Could not send push notification: ${(err as Error).message}`);
    }
    return result;
  }

  private async sendBatch(tokens: string[], input: PushInput, result: PushResult): Promise<void> {
    const res = await this.messaging!.sendEachForMulticast({
      tokens,
      // Data-only: the web service worker and expo-notifications (Android) both draw the notification
      // themselves from these keys. expo-notifications expects custom data as JSON in `body`.
      data: {
        title: input.title,
        message: input.message,
        channelId: 'default',
        body: JSON.stringify({ type: input.type, link: input.link ?? null }),
      },
      android: { priority: 'high' },
      webpush: { headers: { Urgency: 'high', TTL: '86400' } },
    });
    result.sent += res.successCount;
    result.failed += res.failureCount;

    const dead: string[] = [];
    const errors = new Set<string>();
    res.responses.forEach((r, i) => {
      if (r.success) return;
      const code = r.error?.code ?? 'unknown';
      if (DEAD_TOKEN.includes(code)) dead.push(tokens[i]);
      else errors.add(code);
    });
    if (dead.length) await this.devices.delete({ token: In(dead) });
    if (errors.size) this.logger.warn(`Some push notifications failed: ${[...errors].join(', ')}`);
  }
}
