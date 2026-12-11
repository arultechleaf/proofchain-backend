import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUser } from '../../../common/tenant';
import { AiService } from './ai.service';
import { AuditService } from '../../audit/services/audit.service';
import { AiConversation, AiMessageRow } from '../models/ai.entities';
import { PROMPTS, untrusted } from '../constants/prompts';
import { AiMessage } from '../providers/ai-provider.interface';
import { AiToolsService } from './ai-tools.service';

const HISTORY_MESSAGES = 20;
const MAX_TOOL_ROUNDS = 5;
/** Tool results are cut so one large table cannot fill the context window. */
const MAX_TOOL_RESULT_CHARS = 12000;

@Injectable()
export class AssistantService {
  constructor(
    @InjectRepository(AiConversation) private readonly conversations: Repository<AiConversation>,
    @InjectRepository(AiMessageRow) private readonly messages: Repository<AiMessageRow>,
    private readonly ai: AiService,
    private readonly tools: AiToolsService,
    private readonly audit: AuditService,
  ) {}

  list(user: AuthUser) {
    return this.conversations.find({ where: { userId: user.id }, order: { updatedAt: 'DESC' }, take: 100 });
  }

  /** Conversations are private to the user who started them. */
  async get(user: AuthUser, id: number) {
    const conversation = await this.conversations.findOne({ where: { id, userId: user.id } });
    if (!conversation) throw new NotFoundException('Conversation not found');
    const messages = await this.messages.find({ where: { conversationId: id }, order: { id: 'ASC' } });
    return { conversation, messages };
  }

  async create(user: AuthUser, title?: string) {
    return this.conversations.save(
      this.conversations.create({ userId: user.id, companyId: user.companyId ?? null, title: (title || 'New conversation').slice(0, 150) }),
    );
  }

  async rename(user: AuthUser, id: number, title: string) {
    const { conversation } = await this.get(user, id);
    conversation.title = title.slice(0, 150);
    return this.conversations.save(conversation);
  }

  async remove(user: AuthUser, id: number) {
    const { conversation } = await this.get(user, id);
    await this.messages.delete({ conversationId: conversation.id });
    await this.conversations.delete({ id: conversation.id });
  }

  /** Sends a user message, lets the model call read-only tools, and stores the answer. */
  async send(user: AuthUser, conversationId: number | undefined, text: string) {
    const conversation = conversationId ? (await this.get(user, conversationId)).conversation : await this.create(user, text.slice(0, 60));
    const history = (
      await this.messages.find({ where: { conversationId: conversation.id }, order: { id: 'DESC' }, take: HISTORY_MESSAGES })
    ).reverse();

    const userRow = await this.messages.save(this.messages.create({ conversationId: conversation.id, role: 'user', content: text }));

    const today = new Date().toISOString().slice(0, 10);
    const messages: AiMessage[] = [
      { role: 'system', content: `${PROMPTS.assistant}\nToday is ${today}. The user is ${user.name} (role: ${user.role}).` },
      ...history.filter((m) => m.role !== 'tool').map<AiMessage>((m) => ({
        role: m.role as 'user' | 'assistant',
        content: m.role === 'user' ? untrusted(m.content ?? '', 4000) : m.content,
      })),
      { role: 'user', content: untrusted(text, 4000) },
    ];

    const toolDefs = await this.tools.definitionsFor(user);
    const toolLog: NonNullable<AiMessageRow['toolCalls']> = [];
    let tokens = 0;
    let answer: string | null = null;

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const last = round === MAX_TOOL_ROUNDS;
      const res = await this.ai.complete({ user, feature: 'assistant' }, {
        messages,
        tools: last ? undefined : toolDefs,
        temperature: 0.2,
      });
      tokens += res.usage.totalTokens;
      if (!res.toolCalls.length) {
        answer = res.content;
        break;
      }
      messages.push({ role: 'assistant', content: res.content, toolCalls: res.toolCalls });
      for (const call of res.toolCalls) {
        const out = await this.tools.run(user, call.name, call.arguments);
        let args: unknown = call.arguments;
        try { args = JSON.parse(call.arguments); } catch { /* keep raw */ }
        toolLog.push({ name: call.name, arguments: args, rows: out.rows, error: out.error });
        messages.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify(out.result).slice(0, MAX_TOOL_RESULT_CHARS) });
      }
    }

    const reply = await this.messages.save(
      this.messages.create({
        conversationId: conversation.id,
        role: 'assistant',
        content: answer?.trim() || 'I could not produce an answer. Please rephrase your question.',
        toolCalls: toolLog.length ? toolLog : null,
        totalTokens: tokens,
      }),
    );
    conversation.updatedAt = new Date();
    await this.conversations.save(conversation);

    if (toolLog.length) {
      await this.audit.log({
        actorId: user.id, action: 'ai.assistant.tools', resourceType: 'ai_conversation', resourceId: conversation.id,
        details: { tools: toolLog.map((t) => ({ name: t.name, rows: t.rows, error: t.error })) },
      });
    }
    return { conversation, userMessage: userRow, reply };
  }
}
