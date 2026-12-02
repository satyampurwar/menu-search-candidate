import { Body, Controller, Inject, Logger, Module, Post, Res, UseGuards } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RateLimit, RateLimitGuard } from '../common/rate-limit.guard.js';
import { CurrentUser } from '../common/request-context.js';
import { UserGuard } from '../common/user.guard.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AnswerService, LlmModule } from '../llm/llm.module.js';
import { askJsonSchema, askSchema, type AskBody } from '../search/search.dto.js';
import { TenantAccessGuard, TenantsModule } from '../tenants/tenants.module.js';

@ApiTags('ask')
@ApiHeader({ name: 'x-user-id', required: true, example: 'usr_demo' })
@Controller('api')
@UseGuards(UserGuard, TenantAccessGuard, RateLimitGuard)
export class AskController {
  private readonly log = new Logger('Ask');

  constructor(@Inject(AnswerService) private readonly answers: AnswerService) {}

  /**
   * Server-sent events over POST (Nest's @Sse() is GET-only, and questions
   * belong in a body): `results` first, then `token`s, then `done`.
   */
  @Post('ask')
  @RateLimit('ask')
  @ApiBody({ schema: askJsonSchema })
  @ApiProduces('text/event-stream')
  async ask(
    @Body(new ZodValidationPipe(askSchema)) body: AskBody,
    @CurrentUser() userId: string,
    @Res() res: Response,
  ): Promise<void> {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    // Stop paying for tokens once the browser goes away.
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) abort.abort();
    });
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      for await (const ev of this.answers.ask(body.tenantId, body.query, { at: body.at, signal: abort.signal })) {
        if (abort.signal.aborted) break;
        if (ev.type === 'results') send('results', ev.retrieval);
        else if (ev.type === 'token') send('token', { text: ev.text });
        else {
          send('done', ev);
          this.log.log(
            `tenant=${body.tenantId} user=${userId} model=${ev.model ?? '-'} ` +
              `tokens=${ev.usage?.promptTokens ?? 0}+${ev.usage?.completionTokens ?? 0} ` +
              `cost=$${ev.usage?.costUsd ?? 0} firstToken=${ev.timingsMs.firstToken ?? '-'}ms` +
              (ev.error ? ` error="${ev.error}"` : ''),
          );
        }
      }
    } catch (err) {
      this.log.error(err instanceof Error ? err.message : String(err));
      send('error', { message: 'search failed' });
    } finally {
      res.end();
    }
  }
}

@Module({
  imports: [LlmModule, TenantsModule],
  controllers: [AskController],
  providers: [RateLimitGuard],
})
export class AskModule {}
