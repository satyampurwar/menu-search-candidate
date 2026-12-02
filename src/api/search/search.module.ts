import { Body, Controller, HttpCode, Inject, Module, Post, UseGuards } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { RetrievalResult } from '../../core/retrieval/types.js';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard.js';
import { UserGuard } from '../common/user.guard.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { RetrievalModule, RetrievalService } from '../retrieval/retrieval.module.js';
import { TenantAccessGuard, TenantsModule } from '../tenants/tenants.module.js';
import { searchJsonSchema, searchSchema, type SearchBody } from './search.dto.js';

@ApiTags('search')
@ApiHeader({ name: 'x-user-id', required: true, example: 'usr_demo' })
@Controller('api')
@UseGuards(UserGuard, TenantAccessGuard, RateLimitGuard)
export class SearchController {
  constructor(@Inject(RetrievalService) private readonly retrieval: RetrievalService) {}

  /** Retrieval only: ranked restaurants, matched dishes and computed facts. No LLM call. */
  @Post('search')
  @HttpCode(200)
  @RateLimit('search')
  @ApiBody({ schema: searchJsonSchema })
  @ApiOkResponse({ description: 'Ranked restaurants with matched dishes and facts.' })
  search(@Body(new ZodValidationPipe(searchSchema)) body: SearchBody): Promise<RetrievalResult> {
    return this.retrieval.retrieve(body.tenantId, body.query, { at: body.at, limit: body.limit });
  }
}

@Module({
  imports: [RetrievalModule, TenantsModule],
  controllers: [SearchController],
  providers: [RateLimitGuard],
})
export class SearchModule {}
