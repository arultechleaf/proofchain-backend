import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import { AuthUser, readScope } from '../../../common/tenant';
import { Party } from '../../parties/models/party.entity';
import { Payment } from '../../payments/models/payment.entity';
import { RazorpayOrder } from '../../payments/models/razorpay-order.entity';
import { Invoice } from '../../invoices/models/invoice.entity';
import { Delivery } from '../../deliveries/models/delivery.entity';
import { Approval } from '../../approvals/models/approval.entity';
import { ProofRecord } from '../../proofs/models/proof-record.entity';
import { User } from '../../users/models/user.entity';
import { SubscriptionPayment, UserSubscription } from '../../subscriptions/models/subscription.entities';
import { AiDocument } from '../models/ai.entities';

export interface DateRange {
  from: Date;
  to: Date;
}

const MAX_ROWS = 50;

function clampLimit(n: unknown, def = 20) {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), MAX_ROWS) : def;
}

function ymd(d: Date) {
  return d.toISOString().slice(0, 10);
}

/**
 * Read-only, company-scoped queries used by the assistant's tools, analytics, predictions and reports.
 * The AI never writes SQL: it can only call these methods, and every one applies readScope().
 */
@Injectable()
export class AiDataService {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  private scoped<T extends object>(qb: SelectQueryBuilder<T>, user: AuthUser, column: string) {
    const scope = readScope(user);
    if (scope !== undefined) qb.andWhere(`${column} = :scope`, { scope });
    return qb;
  }

  /* ── Customers (parties) ── */

  async customers(user: AuthUser, args: { search?: string; limit?: number } = {}) {
    const qb = this.db.getRepository(Party).createQueryBuilder('p')
      .select(['p.id', 'p.name', 'p.partyType', 'p.phone', 'p.email', 'p.city', 'p.isActive', 'p.createdAt'])
      .where("p.partyType IN ('customer','both')");
    this.scoped(qb, user, 'p.companyId');
    if (args.search) qb.andWhere('(p.name LIKE :s OR p.phone LIKE :s OR p.email LIKE :s)', { s: `%${String(args.search).slice(0, 60)}%` });
    return qb.orderBy('p.createdAt', 'DESC').take(clampLimit(args.limit)).getMany();
  }

  async customerCount(user: AuthUser, range?: DateRange) {
    const qb = this.db.getRepository(Party).createQueryBuilder('p').where("p.partyType IN ('customer','both')");
    this.scoped(qb, user, 'p.companyId');
    if (range) qb.andWhere('p.createdAt BETWEEN :f AND :t', { f: range.from, t: range.to });
    return qb.getCount();
  }

  /** Customers with their last sale and last payment dates, for inactivity analysis. */
  async customerActivity(user: AuthUser) {
    const qb = this.db.getRepository(Party).createQueryBuilder('p')
      .select('p.id', 'id').addSelect('p.name', 'name').addSelect('p.createdAt', 'createdAt')
      .addSelect((sq) => sq.select('MAX(i.invoiceDate)').from(Invoice, 'i').where("i.partyId = p.id AND i.type = 'sale' AND i.status <> 'cancelled'"), 'lastInvoice')
      .addSelect((sq) => sq.select('MAX(pm.paymentDate)').from(Payment, 'pm').where("pm.partyId = p.id AND pm.direction = 'in'"), 'lastPayment')
      .addSelect((sq) => sq.select('COALESCE(SUM(i2.total - i2.paidAmount),0)').from(Invoice, 'i2').where("i2.partyId = p.id AND i2.type = 'sale' AND i2.status IN ('issued','partial')"), 'outstanding')
      .where("p.partyType IN ('customer','both') AND p.isActive = :a", { a: true });
    this.scoped(qb, user, 'p.companyId');
    const rows = await qb.limit(500).getRawMany();
    return rows.map((r) => ({
      id: Number(r.id), name: r.name, createdAt: r.createdAt,
      lastInvoice: r.lastInvoice ?? null, lastPayment: r.lastPayment ?? null, outstanding: Number(r.outstanding ?? 0),
    }));
  }

  /* ── Payments ── */

  async payments(user: AuthUser, args: { partyId?: number; from?: string; to?: string; limit?: number } = {}) {
    const qb = this.db.getRepository(Payment).createQueryBuilder('pm')
      .leftJoin('pm.party', 'p')
      .select(['pm.id', 'pm.direction', 'pm.amount', 'pm.method', 'pm.paymentDate', 'pm.reference', 'pm.invoiceId', 'p.id', 'p.name']);
    this.scoped(qb, user, 'pm.companyId');
    if (args.partyId) qb.andWhere('pm.partyId = :pid', { pid: Number(args.partyId) });
    if (args.from) qb.andWhere('pm.paymentDate >= :f', { f: String(args.from).slice(0, 10) });
    if (args.to) qb.andWhere('pm.paymentDate <= :t', { t: String(args.to).slice(0, 10) });
    return qb.orderBy('pm.paymentDate', 'DESC').addOrderBy('pm.id', 'DESC').take(clampLimit(args.limit)).getMany();
  }

  /** Money in/out and online payment success numbers for a period. */
  async paymentStats(user: AuthUser, range: DateRange) {
    const qb = this.db.getRepository(Payment).createQueryBuilder('pm')
      .select('pm.direction', 'direction').addSelect('COUNT(*)', 'count').addSelect('COALESCE(SUM(pm.amount),0)', 'amount')
      .where('pm.paymentDate BETWEEN :f AND :t', { f: ymd(range.from), t: ymd(range.to) })
      .groupBy('pm.direction');
    this.scoped(qb, user, 'pm.companyId');
    const byDir = await qb.getRawMany();

    const oq = this.db.getRepository(RazorpayOrder).createQueryBuilder('o')
      .select('o.status', 'status').addSelect('COUNT(*)', 'count').addSelect('COALESCE(SUM(o.amount),0)', 'amount')
      .where('o.createdAt BETWEEN :f AND :t', { f: range.from, t: range.to })
      .groupBy('o.status');
    this.scoped(oq, user, 'o.companyId');
    const orders = await oq.getRawMany();

    const sq = this.db.getRepository(SubscriptionPayment).createQueryBuilder('sp')
      .innerJoin(User, 'u', 'u.id = sp.userId')
      .select('sp.status', 'status').addSelect('COUNT(*)', 'count').addSelect('COALESCE(SUM(sp.amount),0)', 'amount')
      .where('sp.createdAt BETWEEN :f AND :t', { f: range.from, t: range.to })
      .groupBy('sp.status');
    this.scoped(sq, user, 'u.companyId');
    const subs = await sq.getRawMany();

    const num = (rows: any[], key: string, val: string, field = 'amount') => Number(rows.find((r) => r[key] === val)?.[field] ?? 0);
    const onlineCreated = orders.reduce((s, r) => s + Number(r.count), 0);
    const onlinePaid = num(orders, 'status', 'paid', 'count');
    const subTotal = subs.reduce((s, r) => s + Number(r.count), 0);
    const subPaid = num(subs, 'status', 'paid', 'count');
    const subFailed = num(subs, 'status', 'failed', 'count');
    return {
      received: num(byDir, 'direction', 'in'),
      receivedCount: num(byDir, 'direction', 'in', 'count'),
      paidOut: num(byDir, 'direction', 'out'),
      paidOutCount: num(byDir, 'direction', 'out', 'count'),
      online: {
        ordersCreated: onlineCreated,
        ordersPaid: onlinePaid,
        // A Razorpay order that was never paid is abandoned or failed checkout.
        unpaidOrders: onlineCreated - onlinePaid,
        successRate: onlineCreated ? Math.round((onlinePaid / onlineCreated) * 1000) / 10 : null,
      },
      subscriptionPayments: {
        total: subTotal, paid: subPaid, failed: subFailed,
        abandoned: subTotal - subPaid - subFailed,
        successRate: subTotal ? Math.round((subPaid / subTotal) * 1000) / 10 : null,
        revenue: num(subs, 'status', 'paid'),
      },
    };
  }

  /* ── Sales / revenue ── */

  async revenueByMonth(user: AuthUser, months = 6) {
    const from = new Date();
    from.setUTCMonth(from.getUTCMonth() - (months - 1), 1);
    const qb = this.db.getRepository(Invoice).createQueryBuilder('i')
      .select('SUBSTRING(i.invoiceDate, 1, 7)', 'month')
      .addSelect('COUNT(*)', 'invoices')
      .addSelect('COALESCE(SUM(i.total),0)', 'sales')
      .addSelect('COALESCE(SUM(i.paidAmount),0)', 'collected')
      .where("i.type = 'sale' AND i.status <> 'cancelled' AND i.invoiceDate >= :f", { f: ymd(from) })
      .groupBy('month').orderBy('month', 'ASC');
    this.scoped(qb, user, 'i.companyId');
    return (await qb.getRawMany()).map((r) => ({
      month: r.month, invoices: Number(r.invoices), sales: Number(r.sales), collected: Number(r.collected),
    }));
  }

  async salesStats(user: AuthUser, range: DateRange) {
    const qb = this.db.getRepository(Invoice).createQueryBuilder('i')
      .select('COUNT(*)', 'count').addSelect('COALESCE(SUM(i.total),0)', 'total').addSelect('COALESCE(SUM(i.paidAmount),0)', 'paid')
      .where("i.type = 'sale' AND i.status <> 'cancelled' AND i.invoiceDate BETWEEN :f AND :t", { f: ymd(range.from), t: ymd(range.to) });
    this.scoped(qb, user, 'i.companyId');
    const r = await qb.getRawOne();
    const oq = this.db.getRepository(Invoice).createQueryBuilder('i')
      .select('COUNT(*)', 'count').addSelect('COALESCE(SUM(i.total - i.paidAmount),0)', 'due')
      .where("i.type = 'sale' AND i.status IN ('issued','partial')");
    this.scoped(oq, user, 'i.companyId');
    const o = await oq.getRawOne();
    return {
      invoices: Number(r?.count ?? 0), sales: Number(r?.total ?? 0), collected: Number(r?.paid ?? 0),
      openInvoices: Number(o?.count ?? 0), outstanding: Number(o?.due ?? 0),
    };
  }

  /* ── Subscriptions ── */

  async subscriptions(user: AuthUser, args: { status?: string; limit?: number } = {}) {
    const qb = this.db.getRepository(UserSubscription).createQueryBuilder('s')
      .innerJoin(User, 'u', 'u.id = s.userId')
      .select(['s.id', 's.userId', 's.planName', 's.finalPrice', 's.currency', 's.startAt', 's.endAt', 's.status'])
      .addSelect('u.name', 'userName');
    // Non-admins see their organization's subscriptions; plain users only their own.
    if (user.role === 'user') qb.andWhere('s.userId = :uid', { uid: user.id });
    else this.scoped(qb, user, 'u.companyId');
    if (args.status) qb.andWhere('s.status = :st', { st: String(args.status) });
    const { entities, raw } = await qb.orderBy('s.endAt', 'DESC').take(clampLimit(args.limit)).getRawAndEntities();
    return entities.map((e, i) => ({ ...e, userName: raw[i]?.userName ?? null }));
  }

  async subscriptionStats(user: AuthUser, range: DateRange) {
    const base = () => {
      const qb = this.db.getRepository(UserSubscription).createQueryBuilder('s').innerJoin(User, 'u', 'u.id = s.userId');
      return this.scoped(qb, user, 'u.companyId');
    };
    const soon = new Date(Date.now() + 7 * 86400_000);
    const [active, newInRange, expiredInRange, expiringSoon, byPlan] = await Promise.all([
      base().andWhere("s.status = 'active'").getCount(),
      base().andWhere('s.createdAt BETWEEN :f AND :t', { f: range.from, t: range.to }).getCount(),
      base().andWhere("s.status = 'expired' AND s.endAt BETWEEN :f AND :t", { f: range.from, t: range.to }).getCount(),
      base().andWhere("s.status = 'active' AND s.endAt <= :soon", { soon }).getCount(),
      base().select('s.planName', 'plan').addSelect('COUNT(*)', 'count').addSelect('COALESCE(SUM(s.finalPrice),0)', 'revenue')
        .andWhere('s.createdAt BETWEEN :f AND :t', { f: range.from, t: range.to }).groupBy('s.planName').getRawMany(),
    ]);
    return {
      active, newInRange, expiredInRange, expiringIn7Days: expiringSoon,
      byPlan: byPlan.map((r) => ({ plan: r.plan, count: Number(r.count), revenue: Number(r.revenue) })),
    };
  }

  /** Active subscriptions with the facts used for renewal risk. */
  async subscriptionRenewalFacts(user: AuthUser) {
    const qb = this.db.getRepository(UserSubscription).createQueryBuilder('s')
      .innerJoin(User, 'u', 'u.id = s.userId')
      .select('s.id', 'id').addSelect('s.userId', 'userId').addSelect('u.name', 'userName').addSelect('s.planName', 'planName')
      .addSelect('s.endAt', 'endAt').addSelect('s.assignedBy', 'assignedBy')
      .addSelect((sq) => sq.select('COUNT(*)').from(UserSubscription, 'p').where('p.userId = s.userId AND p.id < s.id'), 'previous')
      .addSelect((sq) => sq.select('COUNT(*)').from(SubscriptionPayment, 'f').where("f.userId = s.userId AND f.status = 'failed'"), 'failedPayments')
      .where("s.status = 'active'");
    this.scoped(qb, user, 'u.companyId');
    return (await qb.limit(500).getRawMany()).map((r) => ({
      id: Number(r.id), userId: Number(r.userId), userName: r.userName, planName: r.planName, endAt: new Date(r.endAt),
      manual: r.assignedBy != null, previous: Number(r.previous), failedPayments: Number(r.failedPayments),
    }));
  }

  /* ── Deliveries / approvals / documents ── */

  private deliveryScope(qb: SelectQueryBuilder<Delivery>, user: AuthUser) {
    const scope = readScope(user);
    if (scope !== undefined) qb.andWhere('(d.senderCompanyId = :scope OR d.receiverCompanyId = :scope)', { scope });
    return qb;
  }

  async pendingApprovals(user: AuthUser, args: { limit?: number } = {}) {
    const qb = this.db.getRepository(Delivery).createQueryBuilder('d')
      .select(['d.id', 'd.deliveryReference', 'd.description', 'd.quantity', 'd.status', 'd.senderCompanyId', 'd.receiverCompanyId', 'd.createdAt'])
      .where("d.status = 'pending'");
    this.deliveryScope(qb, user);
    const rows = await qb.orderBy('d.createdAt', 'ASC').take(clampLimit(args.limit)).getMany();
    const now = Date.now();
    return rows.map((d) => ({ ...d, waitingDays: Math.floor((now - new Date(d.createdAt).getTime()) / 86400_000) }));
  }

  async approvalStats(user: AuthUser, range: DateRange) {
    const pending = await this.pendingApprovals(user, { limit: MAX_ROWS });
    const qb = this.db.getRepository(Approval).createQueryBuilder('a')
      .innerJoin('a.delivery', 'd')
      .select('a.decision', 'decision').addSelect('COUNT(*)', 'count')
      .addSelect('AVG(TIMESTAMPDIFF(HOUR, d.createdAt, a.createdAt))', 'avgHours')
      .where('a.createdAt BETWEEN :f AND :t', { f: range.from, t: range.to })
      .groupBy('a.decision');
    this.deliveryScope(qb as any, user);
    const decided = await qb.getRawMany();
    return {
      pending: pending.length,
      pendingOver3Days: pending.filter((p) => p.waitingDays > 3).length,
      oldestPendingDays: pending.reduce((m, p) => Math.max(m, p.waitingDays), 0),
      decided: decided.map((r) => ({ decision: r.decision, count: Number(r.count), avgHoursToDecide: r.avgHours == null ? null : Math.round(Number(r.avgHours) * 10) / 10 })),
    };
  }

  /** A delivery's proof and approval history (the blockchain-backed "document"). */
  async documentHistory(user: AuthUser, args: { deliveryId?: number; reference?: string }) {
    const qb = this.db.getRepository(Delivery).createQueryBuilder('d')
      .select(['d.id', 'd.deliveryReference', 'd.description', 'd.status', 'd.blockchainStatus', 'd.payloadHash', 'd.createdAt', 'd.updatedAt']);
    if (args.deliveryId) qb.where('d.id = :id', { id: Number(args.deliveryId) });
    else if (args.reference) qb.where('d.deliveryReference = :ref', { ref: String(args.reference).slice(0, 100) });
    else return null;
    this.deliveryScope(qb, user);
    const delivery = await qb.getOne();
    if (!delivery) return null;
    const [proofs, approvals, files] = await Promise.all([
      this.db.getRepository(ProofRecord).createQueryBuilder('pr')
        .leftJoin('pr.blockchainTransaction', 'tx')
        .select(['pr.id', 'pr.algorithm', 'pr.payloadHash', 'pr.verificationStatus', 'pr.verifiedAt', 'pr.createdAt', 'tx.id', 'tx.transactionHash', 'tx.blockNumber', 'tx.status'])
        .where('pr.deliveryId = :id', { id: delivery.id }).orderBy('pr.createdAt', 'ASC').getMany(),
      this.db.getRepository(Approval).find({ where: { deliveryId: delivery.id }, order: { createdAt: 'ASC' }, select: { id: true, decision: true, comment: true, createdAt: true, reviewerId: true } }),
      this.db.getRepository(AiDocument).find({ where: { deliveryId: delivery.id }, order: { version: 'ASC' }, select: { id: true, documentKey: true, version: true, title: true, sha256: true, createdAt: true } }),
    ]);
    return { delivery, proofs, approvals, attachedFiles: files };
  }

  async recentDeliveries(user: AuthUser, args: { status?: string; limit?: number } = {}) {
    const qb = this.db.getRepository(Delivery).createQueryBuilder('d')
      .select(['d.id', 'd.deliveryReference', 'd.description', 'd.status', 'd.blockchainStatus', 'd.createdAt']);
    this.deliveryScope(qb, user);
    if (args.status) qb.andWhere('d.status = :st', { st: String(args.status) });
    return qb.orderBy('d.createdAt', 'DESC').take(clampLimit(args.limit)).getMany();
  }

  async deliveryStats(user: AuthUser, range: DateRange) {
    const qb = this.db.getRepository(Delivery).createQueryBuilder('d')
      .select('d.status', 'status').addSelect('COUNT(*)', 'count')
      .where('d.createdAt BETWEEN :f AND :t', { f: range.from, t: range.to }).groupBy('d.status');
    this.deliveryScope(qb, user);
    const rows = await qb.getRawMany();
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.count)]));
  }

  /** Everything for a business summary over a period. All values are computed from the database. */
  async businessSnapshot(user: AuthUser, range: DateRange) {
    const [sales, payments, subscriptions, approvals, deliveries, newCustomers] = await Promise.all([
      this.salesStats(user, range),
      this.paymentStats(user, range),
      this.subscriptionStats(user, range),
      this.approvalStats(user, range),
      this.deliveryStats(user, range),
      this.customerCount(user, range),
    ]);
    return { period: { from: range.from.toISOString(), to: range.to.toISOString() }, sales, payments, subscriptions, approvals, deliveries, newCustomers };
  }
}

export function lastDays(days: number): DateRange {
  const to = new Date();
  const from = new Date(to.getTime() - days * 86400_000);
  return { from, to };
}
