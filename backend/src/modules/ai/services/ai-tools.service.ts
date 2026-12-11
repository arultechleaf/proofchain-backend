import { Injectable } from '@nestjs/common';
import { AuthUser } from '../../../common/tenant';
import { AiToolDefinition } from '../providers/ai-provider.interface';
import { AiDataService, lastDays } from './ai-data.service';
import { RolePermissionsService } from '../../role-permissions/services/role-permissions.service';

interface ToolSpec {
  def: AiToolDefinition;
  /** The user must have at least read access to one of these screens. */
  screens: string[];
  run: (user: AuthUser, args: Record<string, unknown>) => Promise<unknown>;
}

const str = (v: unknown, max = 100) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const int = (v: unknown) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/**
 * Functions the assistant may call. Each one is read-only, validates its arguments, applies the caller's
 * organization scope and checks the caller's screen permissions. There is no free-form SQL tool.
 */
@Injectable()
export class AiToolsService {
  private readonly tools: Record<string, ToolSpec>;

  constructor(
    private readonly data: AiDataService,
    private readonly permissions: RolePermissionsService,
  ) {
    this.tools = {
      search_customers: {
        screens: ['parties'],
        def: {
          name: 'search_customers',
          description: 'List customers of the organization, optionally filtered by name, phone or email.',
          parameters: { type: 'object', properties: { search: { type: 'string' }, limit: { type: 'integer', maximum: 50 } }, additionalProperties: false },
        },
        run: (u, a) => this.data.customers(u, { search: str(a.search, 60), limit: int(a.limit) }),
      },
      get_payments: {
        screens: ['payments'],
        def: {
          name: 'get_payments',
          description: 'Payment history (money in from customers and out to suppliers). Dates are YYYY-MM-DD.',
          parameters: {
            type: 'object',
            properties: { partyId: { type: 'integer' }, from: { type: 'string' }, to: { type: 'string' }, limit: { type: 'integer', maximum: 50 } },
            additionalProperties: false,
          },
        },
        run: (u, a) => this.data.payments(u, { partyId: int(a.partyId), from: date(a.from), to: date(a.to), limit: int(a.limit) }),
      },
      get_subscriptions: {
        screens: ['subscription', 'subscription_plans'],
        def: {
          name: 'get_subscriptions',
          description: 'Subscriptions (plan, price paid, start/end dates, status).',
          parameters: { type: 'object', properties: { status: { type: 'string', enum: ['active', 'expired', 'cancelled'] }, limit: { type: 'integer', maximum: 50 } }, additionalProperties: false },
        },
        run: (u, a) => this.data.subscriptions(u, { status: str(a.status, 20), limit: int(a.limit) }),
      },
      get_pending_approvals: {
        screens: ['approvals', 'deliveries'],
        def: {
          name: 'get_pending_approvals',
          description: 'Deliveries waiting for approval, oldest first, with days waiting.',
          parameters: { type: 'object', properties: { limit: { type: 'integer', maximum: 50 } }, additionalProperties: false },
        },
        run: (u, a) => this.data.pendingApprovals(u, { limit: int(a.limit) }),
      },
      get_document_history: {
        screens: ['deliveries', 'verification'],
        def: {
          name: 'get_document_history',
          description: 'Proof, blockchain and approval history of one delivery document, by id or delivery reference. The verificationStatus field is the only source of truth for verification.',
          parameters: { type: 'object', properties: { deliveryId: { type: 'integer' }, reference: { type: 'string' } }, additionalProperties: false },
        },
        run: async (u, a) => (await this.data.documentHistory(u, { deliveryId: int(a.deliveryId), reference: str(a.reference) })) ?? { error: 'Delivery not found' },
      },
      list_deliveries: {
        screens: ['deliveries'],
        def: {
          name: 'list_deliveries',
          description: 'Recent deliveries (documents) with approval and blockchain status.',
          parameters: { type: 'object', properties: { status: { type: 'string', enum: ['draft', 'pending', 'approved', 'rejected', 'completed'] }, limit: { type: 'integer', maximum: 50 } }, additionalProperties: false },
        },
        run: (u, a) => this.data.recentDeliveries(u, { status: str(a.status, 20), limit: int(a.limit) }),
      },
      get_business_summary: {
        screens: ['dashboard', 'reports'],
        def: {
          name: 'get_business_summary',
          description: 'Computed totals for the last N days: sales, collections, payments, subscriptions, approvals, deliveries, new customers.',
          parameters: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 365 } }, additionalProperties: false },
        },
        run: (u, a) => this.data.businessSnapshot(u, lastDays(Math.min(int(a.days) ?? 30, 365))),
      },
      get_monthly_revenue: {
        screens: ['reports', 'sales'],
        def: {
          name: 'get_monthly_revenue',
          description: 'Sales and collections per month for the last N months.',
          parameters: { type: 'object', properties: { months: { type: 'integer', minimum: 1, maximum: 24 } }, additionalProperties: false },
        },
        run: (u, a) => this.data.revenueByMonth(u, Math.min(int(a.months) ?? 6, 24)),
      },
    };
  }

  /** Tool definitions this user is allowed to use. */
  async definitionsFor(user: AuthUser): Promise<AiToolDefinition[]> {
    const out: AiToolDefinition[] = [];
    for (const t of Object.values(this.tools)) if (await this.allowed(user, t)) out.push(t.def);
    return out;
  }

  /** Runs a tool call. Never throws: errors come back as { error } for the model. */
  async run(user: AuthUser, name: string, rawArgs: string): Promise<{ result: unknown; rows?: number; error?: string }> {
    const tool = this.tools[name];
    if (!tool) return { result: { error: 'Unknown tool' }, error: 'Unknown tool' };
    if (!(await this.allowed(user, tool))) return { result: { error: 'Not permitted' }, error: 'Not permitted' };
    let args: Record<string, unknown> = {};
    try {
      const parsed = rawArgs ? JSON.parse(rawArgs) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
    } catch {
      return { result: { error: 'Invalid arguments' }, error: 'Invalid arguments' };
    }
    try {
      const result = await tool.run(user, args);
      return { result, rows: Array.isArray(result) ? result.length : undefined };
    } catch (e) {
      return { result: { error: 'The data could not be loaded' }, error: (e as Error).message.slice(0, 200) };
    }
  }

  private async allowed(user: AuthUser, tool: ToolSpec) {
    for (const s of tool.screens) {
      if ((await this.permissions.levelForUser(user.id, user.role, s)) !== 'none') return true;
    }
    return false;
  }
}
