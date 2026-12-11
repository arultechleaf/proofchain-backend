import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CompaniesService } from './services/companies.service';
import { CompaniesController } from './controllers/companies.controller';
import { Company } from './models/company.entity';
import { User } from '../users/models/user.entity';
import { AuditModule } from '../audit/audit.module';
import { RolesGuard } from '../auth/guards/roles.guard';

@Module({
  imports: [TypeOrmModule.forFeature([Company, User]), AuditModule],
  providers: [CompaniesService, RolesGuard],
  controllers: [CompaniesController],
  exports: [CompaniesService],
})
export class CompaniesModule {}
