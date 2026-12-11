import { describe, expect, it, vi } from 'vitest';
import { NotificationsService } from './notifications.service';
import { PushService } from './push.service';

const input = { type: 'delivery', title: 'Order 1', message: 'Packed', link: '/orders/1' };

function setup(tokens: string[], codes: Array<string | null> = tokens.map(() => null)) {
  const devices = {
    find: vi.fn().mockResolvedValue(tokens.map((token) => ({ token }))),
    delete: vi.fn().mockResolvedValue({}),
    upsert: vi.fn().mockResolvedValue({}),
  };
  let n = 0;
  const sendEachForMulticast = vi.fn(async ({ tokens: batch }: { tokens: string[] }) => {
    const responses = batch.map(() => {
      const code = codes[n++];
      return code ? { success: false, error: { code } } : { success: true };
    });
    const failureCount = responses.filter((r) => !r.success).length;
    return { responses, failureCount, successCount: responses.length - failureCount };
  });
  const svc = new PushService({ get: () => undefined } as never, devices as never);
  return { svc, devices, sendEachForMulticast, turnOn: () => { (svc as any).messaging = { sendEachForMulticast }; } };
}

describe('PushService', () => {
  it('does nothing without Firebase credentials', async () => {
    const { svc, devices } = setup(['a']);
    svc.onModuleInit();
    expect(svc.enabled).toBe(false);
    expect(await svc.sendToUsers([1], input)).toEqual({ sent: 0, failed: 0 });
    expect(devices.find).not.toHaveBeenCalled();
  });

  it('stays off when the service account is broken', () => {
    const svc = new PushService({ get: () => '{not json' } as never, {} as never);
    expect(() => svc.onModuleInit()).not.toThrow();
    expect(svc.enabled).toBe(false);
  });

  it('sends string data the web and Android apps can read', async () => {
    const { svc, sendEachForMulticast, turnOn } = setup(['a']);
    turnOn();
    await svc.sendToUsers([1], input);
    const { data } = sendEachForMulticast.mock.calls[0][0] as unknown as { data: Record<string, string> };
    expect(data).toMatchObject({ title: 'Order 1', message: 'Packed', channelId: 'default' });
    expect(JSON.parse(data.body)).toEqual({ type: 'delivery', link: '/orders/1' });
  });

  it('deletes only tokens that no longer exist', async () => {
    const { svc, devices, turnOn } = setup(
      ['ok', 'gone', 'busy'], [null, 'messaging/registration-token-not-registered', 'messaging/server-unavailable'],
    );
    turnOn();
    expect(await svc.sendToUsers([1], input)).toEqual({ sent: 1, failed: 2 });
    expect(devices.delete).toHaveBeenCalledTimes(1);
    expect(devices.delete.mock.calls[0][0].token.value).toEqual(['gone']);
  });

  it('splits more than 500 devices into batches', async () => {
    const { svc, sendEachForMulticast, turnOn } = setup(Array.from({ length: 501 }, (_, i) => `t${i}`));
    turnOn();
    expect((await svc.sendToUsers([1], input)).sent).toBe(501);
    expect(sendEachForMulticast).toHaveBeenCalledTimes(2);
  });

  it('never throws when Firebase fails', async () => {
    const { svc, sendEachForMulticast, turnOn } = setup(['a']);
    turnOn();
    sendEachForMulticast.mockRejectedValueOnce(new Error('network'));
    await expect(svc.sendToUsers([1], input)).resolves.toEqual({ sent: 0, failed: 0 });
  });
});

describe('NotificationsService push', () => {
  const build = (save: () => Promise<unknown>) => {
    const push = { sendToUsers: vi.fn().mockResolvedValue({ sent: 1, failed: 0 }) };
    const repo = { create: (x: unknown) => x, save: vi.fn(save) };
    const users = { find: vi.fn().mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 2 }]) };
    return { push, svc: new NotificationsService(repo as never, users as never, push as never) };
  };

  it('pushes a saved notification to the same people', async () => {
    const { push, svc } = build(async () => ({}));
    await svc.notifyUser(7, input as never);
    await svc.notifyCompany(3, input as never, 1);
    expect(push.sendToUsers.mock.calls.map((c) => c[0])).toEqual([[7], [2]]);
  });

  it('does not push when saving failed', async () => {
    const { push, svc } = build(async () => { throw new Error('db'); });
    await svc.notifyUser(7, input as never);
    expect(push.sendToUsers).not.toHaveBeenCalled();
  });
});
