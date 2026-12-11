import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';

import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { CompaniesModule } from './modules/companies/companies.module';
import { DeliveriesModule } from './modules/deliveries/deliveries.module';
import { ApprovalsModule } from './modules/approvals/approvals.module';
import { ProofsModule } from './modules/proofs/proofs.module';
import { VerificationModule } from './modules/verification/verification.module';
import { BlockchainModule } from './modules/blockchain/blockchain.module';
import { AuditModule } from './modules/audit/audit.module';

import { User } from './modules/users/models/user.entity';
import { Company } from './modules/companies/models/company.entity';
import { Delivery } from './modules/deliveries/models/delivery.entity';
import { Approval } from './modules/approvals/models/approval.entity';
import { BlockchainTransaction } from './modules/blockchain/models/blockchain-transaction.entity';
import { ProofRecord } from './modules/proofs/models/proof-record.entity';
import { AuditLog } from './modules/audit/models/audit-log.entity';
import { Party } from './modules/parties/models/party.entity';
import { Item } from './modules/items/models/item.entity';
import { StockMovement } from './modules/items/models/stock-movement.entity';
import { Invoice } from './modules/invoices/models/invoice.entity';
import { InvoiceLine } from './modules/invoices/models/invoice-line.entity';
import { Payment } from './modules/payments/models/payment.entity';
import { RazorpayOrder } from './modules/payments/models/razorpay-order.entity';
import { PartiesModule } from './modules/parties/parties.module';
import { ItemsModule } from './modules/items/items.module';
import { InvoicesModule } from './modules/invoices/invoices.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { ReportsModule } from './modules/reports/reports.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { HealthModule } from './modules/health/health.module';
import { EmailOtp } from './modules/email-otp/models/email-otp.entity';
import { Notification } from './modules/notifications/models/notification.entity';
import { DeviceToken } from './modules/notifications/models/device-token.entity';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { BankAccount, BankTransaction } from './modules/cash-bank/models/cash-bank.entities';
import { CashBankModule } from './modules/cash-bank/cash-bank.module';
import { Expense } from './modules/expenses/models/expense.entity';
import { ExpensesModule } from './modules/expenses/expenses.module';
import { Quotation, QuotationLine } from './modules/quotations/models/quotation.entities';
import { QuotationsModule } from './modules/quotations/quotations.module';
import { RolePermission, Role, Screen, UserScreenPermission } from './modules/role-permissions/models/role-permissions';
import { Branch, CompanySettings } from './modules/company-self/models/company-self.entities';
import { ItemBranchStock } from './modules/items/models/item-branch-stock.entity';
import { CompanySelfModule } from './modules/company-self/company-self.module';
import { RolePermissionsModule } from './modules/role-permissions/role-permissions.module';
import { DatabaseViewsModule } from './database/views.module';
import { StoreModule } from './modules/store/store.module';
import { STORE_ENTITIES } from './modules/store/models/store.entities';
import { Wallet, WalletTransaction } from './modules/wallet/models/wallet.entities';
import { Claim, ClaimBankAccount } from './modules/claims/models/claim.entities';
import { WalletModule } from './modules/wallet/wallet.module';
import { ClaimsModule } from './modules/claims/claims.module';
import { SUBSCRIPTION_ENTITIES } from './modules/subscriptions/models/subscription.entities';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { AiModule, AI_ENTITIES } from './modules/ai/ai.module';
import { AiEventsModule } from './modules/ai/ai-events.module';

// Every table uses an auto-increment numeric id (1, 2, 3 ...).
const ENTITIES = [
  User, Company, Delivery, Approval, BlockchainTransaction, ProofRecord, AuditLog,
  Party, Item, StockMovement, Invoice, InvoiceLine, Payment, RazorpayOrder, EmailOtp, Notification, DeviceToken,
  BankAccount, BankTransaction, Expense, Quotation, QuotationLine, RolePermission, Role, Screen, UserScreenPermission, CompanySettings, Branch, ItemBranchStock,
  ...STORE_ENTITIES,
  Wallet, WalletTransaction, Claim, ClaimBankAccount,
  ...SUBSCRIPTION_ENTITIES,
  ...AI_ENTITIES,
];

@Module({
  imports: [
    // ── Configuration ──────────────────────────────────────────────────────
    ConfigModule.forRoot({
      isGlobal: true,
      // .env.local (gitignored, local machine only) overrides .env.
      // On hosting neither file exists, so platform env vars (e.g. MYSQL_URL) are used.
      envFilePath: ['.env.local', '.env'],
    }),

    // ── Rate Limiting ─────────────────────────────────────────────────────
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => [
        {
          ttl: config.get<number>('THROTTLE_TTL', 60) * 1000,
          limit: config.get<number>('THROTTLE_LIMIT', 100),
        },
      ],
    }),

    // ── Database ─────────────────────────────────────────────────────────
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const dbType = config.get<string>('DB_TYPE', 'sqlite');
        if (dbType === 'sqlite') {
          return {
            type: 'better-sqlite3',
            database: config.get<string>('SQLITE_PATH', './proofchain.sqlite'),
            entities: ENTITIES,
            synchronize: true,
            logging: config.get<string>('DB_LOGGING', 'false') === 'true',
          } as any;
        }
        const sslEnabled = config.get<string>('DB_SSL', 'false') === 'true';
        const databaseUrl = config.get<string>('DATABASE_URL') || config.get<string>('MYSQL_URL');
        if (databaseUrl) {
          return {
            type: 'mysql',
            url: databaseUrl,
            entities: ENTITIES,
            synchronize: config.get<string>('DB_SYNCHRONIZE', 'false') === 'true',
            logging: config.get<string>('DB_LOGGING', 'false') === 'true',
            charset: 'utf8mb4',
            timezone: 'Z',
            ssl: sslEnabled ? { rejectUnauthorized: false } : undefined,
          };
        }
        return {
          type: 'mysql',
          host: config.get<string>('DB_HOST', 'localhost'),
          port: Number(config.get<number | string>('DB_PORT', 3306)),
          username: config.get<string>('DB_USERNAME', 'proofchain'),
          password: config.get<string>('DB_PASSWORD', ''),
          database: config.get<string>('DB_DATABASE', 'proofchain_db'),
          entities: ENTITIES,
          synchronize: config.get<string>('DB_SYNCHRONIZE', 'false') === 'true',
          logging: config.get<string>('DB_LOGGING', 'false') === 'true',
          charset: 'utf8mb4',
          timezone: 'Z',
          ssl: sslEnabled ? { rejectUnauthorized: false } : undefined,
        };
      },
    }),

    // ── Feature Modules ───────────────────────────────────────────────────
    AiEventsModule,
    AuthModule,
    UsersModule,
    CompaniesModule,
    DeliveriesModule,
    ApprovalsModule,
    ProofsModule,
    VerificationModule,
    BlockchainModule,
    AuditModule,
    DashboardModule,
    HealthModule,
    PartiesModule,
    ItemsModule,
    InvoicesModule,
    PaymentsModule,
    ReportsModule,
    NotificationsModule,
    CashBankModule,
    ExpensesModule,
    QuotationsModule,
    RolePermissionsModule,
    CompanySelfModule,
    DatabaseViewsModule,
    StoreModule,
    WalletModule,
    ClaimsModule,
    SubscriptionsModule,
    AiModule,
  ],
})
export class AppModule {}
