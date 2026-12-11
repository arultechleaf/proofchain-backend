import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { Screen } from '../../auth/decorators/screen.decorator';
import { ScreenGuard } from '../../auth/guards/screen.guard';
import { CreateRoleDto, RolePermissionsService, SetUserAccessDto, UpdatePermissionsDto } from '../services/role-permissions.service';

@ApiTags('roles')
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, ScreenGuard)
@Controller('roles')
export class RolePermissionsController {
  constructor(private readonly service: RolePermissionsService) {}

  /** Open to every signed-in user: the sidebar and route guard are built from this. */
  @Get('permissions/me')
  @ApiOperation({ summary: 'Screens and the access level the signed-in user has on each' })
  async mine(@Request() req) {
    return { data: { role: req.user.role, screens: await this.service.forUser(req.user.id, req.user.role) } };
  }

  /** The role list is needed by the user form, so any signed-in user may read it. */
  @Get()
  @ApiOperation({ summary: 'List the roles that can be assigned to users' })
  async roles() {
    return { data: await this.service.roleList() };
  }

  @Get('permissions')
  @Screen('roles')
  @ApiOperation({ summary: 'Permission matrix: what each role may do on each screen' })
  async matrix() {
    return { data: await this.service.matrix() };
  }

  @Put('permissions')
  @Screen('roles')
  @ApiOperation({ summary: 'Change one or more role permissions' })
  async update(@Body() body: UpdatePermissionsDto, @Request() req) {
    return { data: await this.service.update(body, req.user.id) };
  }

  @Get('users/:id/access')
  @Screen('roles')
  @ApiOperation({ summary: "One user's screens: what their role gives, their own setting, and the result" })
  async userAccess(@Param('id', ParseIntPipe) id: number) {
    return { data: await this.service.userAccess(id) };
  }

  @Put('users/:id/access')
  @Screen('roles')
  @ApiOperation({ summary: "Give a user their own access level on one or more screens (null = use the role's level)" })
  async setUserAccess(@Param('id', ParseIntPipe) id: number, @Body() body: SetUserAccessDto, @Request() req) {
    return { data: await this.service.setUserAccess(id, body, req.user.id) };
  }

  @Post()
  @Screen('roles')
  @ApiOperation({ summary: 'Create a role (it starts with no access)' })
  async create(@Body() body: CreateRoleDto, @Request() req) {
    return { data: await this.service.createRole(body, req.user.id) };
  }

  @Delete(':key')
  @Screen('roles')
  @ApiOperation({ summary: 'Delete a custom role that no user has' })
  async remove(@Param('key') key: string, @Request() req) {
    return { data: await this.service.deleteRole(key, req.user.id) };
  }
}
