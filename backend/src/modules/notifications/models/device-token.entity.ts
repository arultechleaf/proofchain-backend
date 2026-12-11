import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

export const PUSH_PLATFORMS = ['web', 'android'] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

/** One browser or phone that receives push notifications. A token belongs to whoever signed in on it last. */
@Entity('device_tokens')
export class DeviceToken {
  @PrimaryGeneratedColumn()
  id: number;

  @Index()
  @Column({ name: 'user_id', type: 'int' })
  userId: number;

  /** Firebase Cloud Messaging registration token (case-sensitive). */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 512, charset: 'ascii', collation: 'ascii_bin' })
  token: string;

  @Column({ type: 'varchar', length: 10 })
  platform: PushPlatform;

  @Column({ name: 'last_used_at', type: 'datetime' })
  lastUsedAt: Date;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
