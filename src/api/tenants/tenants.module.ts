import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Injectable,
  Module,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { isMember, tenantsForUser, type TenantSummary } from '../../core/auth.js';
import type { Pool } from '../../core/db/pool.js';
import { CurrentUser, type AuthedRequest } from '../common/request-context.js';
import { UserGuard } from '../common/user.guard.js';
import { APP_POOL } from '../tokens.js';

@Injectable()
export class TenantsService {
  constructor(@Inject(APP_POOL) private readonly pool: Pool) {}

  list(userId: string): Promise<TenantSummary[]> {
    return tenantsForUser(this.pool, userId);
  }

  isMember(tenantId: string, userId: string): Promise<boolean> {
    return isMember(this.pool, tenantId, userId);
  }
}

/**
 * Authorizes the tenantId in the request body against the caller's
 * memberships. The UI's tenant dropdown is not a security boundary; this is.
 * Must run after UserGuard.
 */
@Injectable()
export class TenantAccessGuard implements CanActivate {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const tenantId = (req.body as { tenantId?: unknown } | undefined)?.tenantId;
    if (typeof tenantId !== 'string' || !tenantId) throw new BadRequestException('tenantId is required');
    if (!(await this.tenants.isMember(tenantId, req.userId!))) {
      throw new ForbiddenException('no access to this tenant');
    }
    req.tenantId = tenantId;
    return true;
  }
}

@ApiTags('tenants')
@ApiHeader({ name: 'x-user-id', required: true, example: 'usr_demo' })
@Controller('api/tenants')
@UseGuards(UserGuard)
export class TenantsController {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  @Get()
  @ApiOkResponse({ description: 'Restaurant groups the caller may search.' })
  async list(@CurrentUser() userId: string): Promise<{ tenants: TenantSummary[] }> {
    return { tenants: await this.tenants.list(userId) };
  }
}

@Module({
  controllers: [TenantsController],
  providers: [TenantsService, TenantAccessGuard],
  exports: [TenantsService, TenantAccessGuard],
})
export class TenantsModule {}
