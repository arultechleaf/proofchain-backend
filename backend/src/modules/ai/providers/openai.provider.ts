import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';
import { AiCompletionRequest, AiCompletionResult, AiMessage, AiProvider } from './ai-provider.interface';

/** OpenAI Chat Completions. The API key stays on the server and is read only from the environment. */
@Injectable()
export class OpenAiProvider implements AiProvider {
  readonly name = 'openai';
  private client: OpenAI | null = null;

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return !!this.config.get<string>('OPENAI_API_KEY');
  }

  defaultModel(): string {
    return this.config.get<string>('OPENAI_MODEL') || 'gpt-4o-mini';
  }

  private getClient(): OpenAI {
    if (!this.client) {
      this.client = new OpenAI({
        apiKey: this.config.get<string>('OPENAI_API_KEY'),
        timeout: Number(this.config.get('AI_TIMEOUT', 60000)),
        maxRetries: 2,
      });
    }
    return this.client;
  }

  async complete(req: AiCompletionRequest): Promise<AiCompletionResult> {
    const model = req.model || this.defaultModel();
    const res = await this.getClient().chat.completions.create({
      model,
      messages: req.messages.map(toOpenAiMessage),
      tools: req.tools?.length
        ? req.tools.map<ChatCompletionTool>((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.parameters },
          }))
        : undefined,
      response_format: req.json ? { type: 'json_object' } : undefined,
      max_completion_tokens: req.maxTokens,
      temperature: req.temperature,
    });

    const choice = res.choices[0];
    const toolCalls = (choice?.message?.tool_calls ?? [])
      .filter((c) => c.type === 'function')
      .map((c: any) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments }));

    return {
      content: choice?.message?.content ?? null,
      toolCalls,
      finishReason: choice?.finish_reason ?? null,
      model: res.model,
      usage: {
        promptTokens: res.usage?.prompt_tokens ?? 0,
        completionTokens: res.usage?.completion_tokens ?? 0,
        totalTokens: res.usage?.total_tokens ?? 0,
      },
    };
  }
}

function toOpenAiMessage(m: AiMessage): ChatCompletionMessageParam {
  if (m.role === 'tool') {
    return { role: 'tool', tool_call_id: m.toolCallId ?? '', content: m.content ?? '' };
  }
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return {
      role: 'assistant',
      content: m.content,
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: c.arguments },
      })),
    };
  }
  return { role: m.role, content: m.content ?? '' } as ChatCompletionMessageParam;
}
