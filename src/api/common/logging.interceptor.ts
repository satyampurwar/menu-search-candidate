import { Injectable, Logger, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { finalize, type Observable } from 'rxjs';
import type { AuthedRequest } from './request-context.js';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly log = new Logger('HTTP');

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const started = performance.now();
    return next.handle().pipe(
      finalize(() => {
        const ms = Math.round(performance.now() - started);
        this.log.log(
          `${req.method} ${req.originalUrl} ${res.statusCode} ${ms}ms user=${req.userId ?? '-'} tenant=${req.tenantId ?? '-'}`,
        );
      }),
    );
  }
}
