import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Claim, ClaimBankAccount } from './models/claim.entities';
import { ClaimsController } from './controllers/claims.controller';
import { ClaimsService } from './services/claims.service';
import { RazorpayXService } from './services/razorpayx.service';
import { WalletModule } from '../wallet/wallet.module';

@Module({
  imports: [TypeOrmModule.forFeature([Claim, ClaimBankAccount]), WalletModule],
  controllers: [ClaimsController],
  providers: [ClaimsService, RazorpayXService],
})
export class ClaimsModule {}
