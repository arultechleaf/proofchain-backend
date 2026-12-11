/** Provider-neutral types. Every AI vendor (OpenAI today, others later) implements AiProvider. */

export type AiRole = 'system' | 'user' | 'assistant' | 'tool';

export interface AiToolCall {
  id: string;
  name: string;
  /** Raw JSON text produced by the model. Always validate before use. */
  arguments: string;
}

export interface AiMessage {
  role: AiRole;
  content: string | null;
  /** Set on assistant messages that ask for tools. */
  toolCalls?: AiToolCall[];
  /** Set on tool messages: the call this result answers. */
  toolCallId?: string;
}

export interface AiToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface AiCompletionRequest {
  messages: AiMessage[];
  tools?: AiToolDefinition[];
  /** Ask the model for a JSON object reply. */
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  model?: string;
}

export interface AiUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AiCompletionResult {
  content: string | null;
  toolCalls: AiToolCall[];
  finishReason: string | null;
  model: string;
  usage: AiUsage;
}

export interface AiProvider {
  readonly name: string;
  isConfigured(): boolean;
  defaultModel(): string;
  complete(req: AiCompletionRequest): Promise<AiCompletionResult>;
}

export const AI_PROVIDER = Symbol('AI_PROVIDER');
