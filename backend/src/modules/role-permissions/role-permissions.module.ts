import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Role, RolePermission, Screen, UserScreenPermission } from './models/role-permissions';
import { RolePermissionsService } from './services/role-permissions.service';
import { RolePermissionsController } from './controllers/role-permissions.controller';
import { AuditModule } from '../audit/audit.module';
import { User } from '../users/models/user.entity';
import { ScreenGuard } from '../auth/guards/screen.guard';

/** Global so any controller can use `@Screen(...)` + `ScreenGuard` without importing this module. */
@Global()
@Module({
  imports: [TypeOrmModule.forFeature([Role, Screen, RolePermission, UserScreenPermission, User]), AuditModule],
  providers: [RolePermissionsService, ScreenGuard],
  controllers: [RolePermissionsController],
  exports: [RolePermissionsService, ScreenGuard],
})
export class RolePermissionsModule {}
