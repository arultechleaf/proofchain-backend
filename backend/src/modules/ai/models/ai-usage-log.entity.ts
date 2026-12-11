import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** One row per AI provider call: who asked, for what feature, and how many tokens it used. No prompt text is stored. */
@Entity('ai_usage_logs')
@Index(['companyId', 'createdAt'])
@Index(['userId', 'createdAt'])
export class AiUsageLog {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int', nullable: true })
  companyId: number | null;

  @Column({ name: 'user_id', type: 'int', nullable: true })
  userId: number | null;

  /** assistant, documents, analytics, automation, predictions, reports, system. */
  @Column({ type: 'varchar', length: 30 })
  feature: string;

  @Column({ type: 'varchar', length: 20 })
  provider: string;

  @Column({ type: 'varchar', length: 60 })
  model: string;

  @Column({ name: 'prompt_tokens', type: 'int', default: 0 })
  promptTokens: number;

  @Column({ name: 'completion_tokens', type: 'int', default: 0 })
  completionTokens: number;

  @Column({ name: 'total_tokens', type: 'int', default: 0 })
  totalTokens: number;

  @Column({ name: 'latency_ms', type: 'int', default: 0 })
  latencyMs: number;

  /** success or error. */
  @Column({ type: 'varchar', length: 10 })
  status: 'success' | 'error';

  @Column({ name: 'error_message', type: 'varchar', length: 500, nullable: true })
  errorMessage: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}
