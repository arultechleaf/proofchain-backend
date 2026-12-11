import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Wallet, WalletTransaction } from './models/wallet.entities';
import { WalletService } from './services/wallet.service';
import { WalletController } from './controllers/wallet.controller';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuditModule } from '../audit/audit.module';
import { AuditLog } from '../audit/models/audit-log.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([Wallet, WalletTransaction, AuditLog]),
    AuditModule,
  ],
  controllers: [WalletController],
  providers: [WalletService, RolesGuard],
  exports: [WalletService],
})
export class WalletModule {}
