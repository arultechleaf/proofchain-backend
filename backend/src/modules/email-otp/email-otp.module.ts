import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EmailOtpController } from './controllers/email-otp.controller';
import { EmailOtp } from './models/email-otp.entity';
import { EmailOtpService } from './services/email-otp.service';

@Module({
  imports: [TypeOrmModule.forFeature([EmailOtp])],
  controllers: [EmailOtpController],
  providers: [EmailOtpService],
  exports: [EmailOtpService],
})
export class EmailOtpModule {}
