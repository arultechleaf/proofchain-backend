import { describe, expect, it, vi } from 'vitest';
import { AiToolsService } from './ai-tools.service';

const user = { id: 3, email: 'a@b.c', role: 'company_a', companyId: 3, name: 'A' };

function setup(levels: Record<string, string>) {
  const data = {
    payments: vi.fn(async () => [{ id: 1 }, { id: 2 }]),
    customers: vi.fn(async () => []),
  } as any;
  const permissions = { levelForUser: vi.fn(async (_u: number, _r: string, s: string) => levels[s] ?? 'none') } as any;
  return { svc: new AiToolsService(data, permissions), data };
}

describe('AiToolsService', () => {
  it('only offers tools for screens the user can open', async () => {
    const { svc } = setup({ payments: 'read' });
    const names = (await svc.definitionsFor(user)).map((d) => d.name);
    expect(names).toEqual(['get_payments']);
  });

  it('refuses a tool the user has no screen access to, without touching data', async () => {
    const { svc, data } = setup({ payments: 'none' });
    const out = await svc.run(user, 'get_payments', '{}');
    expect(out.error).toBe('Not permitted');
    expect(data.payments).not.toHaveBeenCalled();
  });

  it('rejects unknown tools and malformed arguments', async () => {
    const { svc } = setup({ payments: 'full' });
    expect((await svc.run(user, 'run_sql', '{"q":"DROP TABLE users"}')).error).toBe('Unknown tool');
    expect((await svc.run(user, 'get_payments', '{not json')).error).toBe('Invalid arguments');
  });

  it('sanitises arguments before querying', async () => {
    const { svc, data } = setup({ payments: 'own' });
    const out = await svc.run(user, 'get_payments', JSON.stringify({ partyId: '5; DROP', from: '2026-01-01', to: 'yesterday', limit: 5 }));
    expect(out.rows).toBe(2);
    expect(data.payments).toHaveBeenCalledWith(user, { partyId: undefined, from: '2026-01-01', to: undefined, limit: 5 });
  });
});
