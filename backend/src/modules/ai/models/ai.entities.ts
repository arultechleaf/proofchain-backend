import {
  Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn,
} from 'typeorm';
import { AiUsageLog } from './ai-usage-log.entity';

/* ── Assistant ─────────────────────────────────────────────────────────── */

@Entity('ai_conversations')
@Index(['userId', 'updatedAt'])
export class AiConversation {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int', nullable: true })
  companyId: number | null;

  @Column({ name: 'user_id', type: 'int' })
  userId: number;

  @Column({ type: 'varchar', length: 150, default: 'New conversation' })
  title: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}

export type AiMessageRole = 'user' | 'assistant' | 'tool';

@Entity('ai_messages')
@Index(['conversationId', 'id'])
export class AiMessageRow {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'conversation_id', type: 'int' })
  conversationId: number;

  @ManyToOne(() => AiConversation, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'conversation_id' })
  conversation: AiConversation;

  @Column({ type: 'varchar', length: 10 })
  role: AiMessageRole;

  @Column({ type: 'text', nullable: true })
  content: string | null;

  /** Tool calls the assistant made for this answer (name + arguments + short result note). */
  @Column({ name: 'tool_calls', type: 'simple-json', nullable: true })
  toolCalls: Array<{ name: string; arguments: unknown; rows?: number; error?: string }> | null;

  @Column({ name: 'total_tokens', type: 'int', default: 0 })
  totalTokens: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}

/* ── Background tasks ──────────────────────────────────────────────────── */

export type AiTaskStatus = 'queued' | 'running' | 'completed' | 'failed';
export type AiTaskType = 'document_analysis' | 'document_compare' | 'analytics' | 'predictions' | 'report' | 'workflow';

@Entity('ai_tasks')
@Index(['companyId', 'createdAt'])
@Index(['status', 'createdAt'])
export class AiTask {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int', nullable: true })
  companyId: number | null;

  /** Null for system tasks started by events. */
  @Column({ name: 'user_id', type: 'int', nullable: true })
  userId: number | null;

  @Column({ type: 'varchar', length: 30 })
  type: AiTaskType;

  @Column({ type: 'varchar', length: 15, default: 'queued' })
  status: AiTaskStatus;

  @Column({ type: 'simple-json', nullable: true })
  input: Record<string, unknown> | null;

  @Column({ type: 'simple-json', nullable: true })
  result: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  error: string | null;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ name: 'started_at', type: 'datetime', nullable: true })
  startedAt: Date | null;

  @Column({ name: 'finished_at', type: 'datetime', nullable: true })
  finishedAt: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}

/* ── Workflow automation ───────────────────────────────────────────────── */

export const AI_EVENTS = [
  'CUSTOMER_CREATED', 'SUBSCRIPTION_CREATED', 'SUBSCRIPTION_EXPIRING', 'PAYMENT_SUCCESSFUL', 'PAYMENT_FAILED',
  'DOCUMENT_UPLOADED', 'DOCUMENT_VERSION_UPDATED', 'APPROVAL_REQUESTED', 'APPROVAL_COMPLETED', 'APPROVAL_PENDING',
] as const;
export type AiEventName = (typeof AI_EVENTS)[number];

/**
 * Step actions a workflow may run. None of them changes money, prices, permissions or the blockchain.
 *  - ai_summary:            AI writes a short summary of the event (stored in the log, labelled AI-generated)
 *  - notify_users:          in-app notification to the organization's admins/managers (or the event's user)
 *  - request_approval:      queue a proposed action for a human to approve in ai_approvals
 *  - analyze_document:      start Document Intelligence on the uploaded document
 */
export const AI_STEP_ACTIONS = ['ai_summary', 'notify_users', 'request_approval', 'analyze_document'] as const;
export type AiStepAction = (typeof AI_STEP_ACTIONS)[number];

@Entity('ai_workflows')
@Index(['companyId', 'event', 'isActive'])
export class AiWorkflow {
  @PrimaryGeneratedColumn()
  id: number;

  /** Null = applies to every organization (only admins can make these). */
  @Column({ name: 'company_id', type: 'int', nullable: true })
  companyId: number | null;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 40 })
  event: AiEventName;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;

  @Column({ name: 'created_by', type: 'int', nullable: true })
  createdBy: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}

@Entity('ai_workflow_steps')
@Index(['workflowId', 'stepOrder'])
export class AiWorkflowStep {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'workflow_id', type: 'int' })
  workflowId: number;

  @ManyToOne(() => AiWorkflow, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workflow_id' })
  workflow: AiWorkflow;

  @Column({ name: 'step_order', type: 'int' })
  stepOrder: number;

  @Column({ type: 'varchar', length: 30 })
  action: AiStepAction;

  /** Action options, e.g. { instruction } for ai_summary or { title } for notify_users. */
  @Column({ type: 'simple-json', nullable: true })
  config: Record<string, unknown> | null;
}

export type AiWorkflowRunStatus = 'running' | 'completed' | 'failed';

@Entity('ai_workflow_logs')
@Index(['workflowId', 'createdAt'])
@Index(['companyId', 'createdAt'])
export class AiWorkflowLog {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'workflow_id', type: 'int' })
  workflowId: number;

  @ManyToOne(() => AiWorkflow, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workflow_id' })
  workflow: AiWorkflow;

  @Column({ name: 'company_id', type: 'int', nullable: true })
  companyId: number | null;

  @Column({ name: 'task_id', type: 'int', nullable: true })
  taskId: number | null;

  @Column({ type: 'varchar', length: 40 })
  event: string;

  /** Ids only (e.g. paymentId), never credentials or document text. */
  @Column({ name: 'event_payload', type: 'simple-json', nullable: true })
  eventPayload: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 15 })
  status: AiWorkflowRunStatus;

  @Column({ name: 'step_results', type: 'simple-json', nullable: true })
  stepResults: Array<{ step: number; action: string; ok: boolean; output?: unknown; error?: string }> | null;

  @Column({ type: 'varchar', length: 1000, nullable: true })
  error: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @Column({ name: 'finished_at', type: 'datetime', nullable: true })
  finishedAt: Date | null;
}

/* ── Human approval of AI-proposed actions ─────────────────────────────── */

export type AiApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';

@Entity('ai_approvals')
@Index(['companyId', 'status'])
export class AiApproval {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int', nullable: true })
  companyId: number | null;

  @Column({ name: 'workflow_log_id', type: 'int', nullable: true })
  workflowLogId: number | null;

  /** What will happen after approval. Only actions in AI_APPROVABLE_ACTIONS are ever executed. */
  @Column({ type: 'varchar', length: 40 })
  action: string;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'simple-json', nullable: true })
  payload: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 15, default: 'pending' })
  status: AiApprovalStatus;

  @Column({ name: 'decided_by', type: 'int', nullable: true })
  decidedBy: number | null;

  @Column({ name: 'decided_at', type: 'datetime', nullable: true })
  decidedAt: Date | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}

/* ── Documents ─────────────────────────────────────────────────────────── */

/** Uploaded file kept for AI analysis. Versions share a document_key. The file itself is on disk, not in MySQL. */
@Entity('ai_documents')
@Index(['companyId', 'documentKey', 'version'], { unique: true })
export class AiDocument {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'uploaded_by', type: 'int' })
  uploadedBy: number;

  @Column({ name: 'document_key', type: 'varchar', length: 64 })
  documentKey: string;

  @Column({ type: 'int', default: 1 })
  version: number;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ name: 'file_name', type: 'varchar', length: 255 })
  fileName: string;

  @Column({ name: 'mime_type', type: 'varchar', length: 100 })
  mimeType: string;

  @Column({ name: 'size_bytes', type: 'int' })
  sizeBytes: number;

  /** SHA-256 of the file bytes, for integrity checks against the delivery proof. */
  @Column({ name: 'sha256', type: 'varchar', length: 64 })
  sha256: string;

  @Column({ name: 'storage_path', type: 'varchar', length: 300 })
  storagePath: string;

  /** Optional link to a delivery whose proof is on the blockchain. */
  @Column({ name: 'delivery_id', type: 'int', nullable: true })
  deliveryId: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}

@Entity('ai_document_analysis')
@Index(['documentId'])
@Index(['companyId', 'createdAt'])
export class AiDocumentAnalysis {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int' })
  companyId: number;

  @Column({ name: 'document_id', type: 'int' })
  documentId: number;

  @ManyToOne(() => AiDocument, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'document_id' })
  document: AiDocument;

  /** Set when this is a comparison with an earlier version. */
  @Column({ name: 'compared_document_id', type: 'int', nullable: true })
  comparedDocumentId: number | null;

  @Column({ type: 'varchar', length: 15 })
  kind: 'analysis' | 'comparison';

  @Column({ type: 'text', nullable: true })
  summary: string | null;

  /** Structured AI output: extracted fields, missing info, differences, suspicious items. */
  @Column({ type: 'simple-json', nullable: true })
  findings: Record<string, unknown> | null;

  /** Facts that do not come from AI: file hash, linked delivery proof status. */
  @Column({ name: 'integrity', type: 'simple-json', nullable: true })
  integrity: Record<string, unknown> | null;

  @Column({ name: 'risk_level', type: 'varchar', length: 10, nullable: true })
  riskLevel: 'low' | 'medium' | 'high' | null;

  @Column({ name: 'task_id', type: 'int', nullable: true })
  taskId: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}

/* ── Analytics, predictions ────────────────────────────────────────────── */

@Entity('ai_insights')
@Index(['companyId', 'kind', 'createdAt'])
export class AiInsight {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int', nullable: true })
  companyId: number | null;

  @Column({ name: 'created_by', type: 'int', nullable: true })
  createdBy: number | null;

  /** daily_summary, monthly_revenue, business_insights … */
  @Column({ type: 'varchar', length: 40 })
  kind: string;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  /** Numbers computed from the database (verified facts). */
  @Column({ type: 'simple-json', nullable: true })
  metrics: Record<string, unknown> | null;

  /** AI narrative and recommendations (AI-generated, not facts). */
  @Column({ type: 'text', nullable: true })
  narrative: string | null;

  @Column({ type: 'simple-json', nullable: true })
  recommendations: string[] | null;

  @Column({ name: 'period_start', type: 'datetime', nullable: true })
  periodStart: Date | null;

  @Column({ name: 'period_end', type: 'datetime', nullable: true })
  periodEnd: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}

@Entity('ai_predictions')
@Index(['companyId', 'kind', 'createdAt'])
export class AiPrediction {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'company_id', type: 'int', nullable: true })
  companyId: number | null;

  /** renewal_risk, customer_inactivity, payment_failures, approval_delay, workflow_bottleneck, business_trend. */
  @Column({ type: 'varchar', length: 40 })
  kind: string;

  /** What the prediction is about, e.g. "party" + id. */
  @Column({ name: 'subject_type', type: 'varchar', length: 30, nullable: true })
  subjectType: string | null;

  @Column({ name: 'subject_id', type: 'int', nullable: true })
  subjectId: number | null;

  /** 0-100 risk / likelihood score from the scoring rules. */
  @Column({ type: 'int' })
  score: number;

  @Column({ type: 'varchar', length: 10 })
  level: 'low' | 'medium' | 'high';

  /** Facts the score was computed from. */
  @Column({ type: 'simple-json', nullable: true })
  evidence: Record<string, unknown> | null;

  /** AI explanation (prediction, not fact). */
  @Column({ type: 'text', nullable: true })
  explanation: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;
}

export const AI_ENTITIES = [
  AiUsageLog, AiConversation, AiMessageRow, AiTask, AiWorkflow, AiWorkflowStep, AiWorkflowLog, AiApproval,
  AiDocument, AiDocumentAnalysis, AiInsight, AiPrediction,
];
