import {
  Body,
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  Inject,
  Module,
  NotFoundException,
  Post,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiTags } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AppConfig } from '../../core/config.js';
import type { Embedder } from '../../core/embeddings/embedder.js';
import { ingestAll, SEED_DIR, type TenantIngestReport } from '../../core/ingest/index.js';
import { invalidateTenantMeta } from '../../core/retrieval/retrieve.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { OwnerPoolProvider } from '../database/database.module.js';
import { EmbeddingsModule } from '../embeddings/embeddings.module.js';
import { APP_CONFIG, EMBEDDER, OWNER_POOL } from '../tokens.js';

const ingestSchema = z.object({ tenantId: z.string().min(1).optional(), force: z.boolean().optional() });

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

@ApiTags('admin')
@ApiHeader({ name: 'x-admin-token', required: true })
@Controller('api/admin')
export class IngestController {
  constructor(
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    @Inject(OWNER_POOL) private readonly owner: OwnerPoolProvider,
    @Inject(EMBEDDER) private readonly embedder: Embedder,
  ) {}

  /** Re-reads seed/menus and re-indexes changed tenants. Disabled unless ADMIN_TOKEN is set. */
  @Post('ingest')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(ingestSchema) as Record<string, unknown> })
  async ingest(
    @Headers('x-admin-token') token: string | undefined,
    @Body(new ZodValidationPipe(ingestSchema)) body: z.infer<typeof ingestSchema>,
  ): Promise<{ reports: TenantIngestReport[] }> {
    if (!this.cfg.ADMIN_TOKEN) throw new NotFoundException();
    if (!token || !sameToken(token, this.cfg.ADMIN_TOKEN)) throw new ForbiddenException();
    const reports = await ingestAll(this.owner.get(), this.embedder, { seedDir: SEED_DIR, ...body });
    invalidateTenantMeta();
    return { reports };
  }
}

@Module({
  imports: [EmbeddingsModule],
  controllers: [IngestController],
})
export class IngestModule {}
