import { Catch, HttpException, HttpStatus, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { ForbiddenTenantError } from '../../core/auth.js';
import { UpstreamError } from '../../core/embeddings/embedder.js';

/**
 * Maps domain and upstream errors to HTTP statuses. Upstream bodies and
 * stack traces are logged, never returned, so provider details and keys
 * cannot leak to clients.
 */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('HttpError');

  catch(err: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof HttpException) {
      const body = err.getResponse();
      res.status(err.getStatus()).json(typeof body === 'string' ? { statusCode: err.getStatus(), message: body } : body);
      return;
    }
    if (err instanceof ForbiddenTenantError) {
      res.status(HttpStatus.FORBIDDEN).json({ statusCode: 403, message: 'no access to this tenant' });
      return;
    }
    if (err instanceof UpstreamError) {
      this.log.warn(err.message);
      res.status(HttpStatus.BAD_GATEWAY).json({ statusCode: 502, message: 'upstream model provider error' });
      return;
    }
    this.log.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ statusCode: 500, message: 'internal error' });
  }
}
