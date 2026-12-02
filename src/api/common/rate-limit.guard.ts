import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import type { AppConfig } from '../../core/config.js';
import { APP_CONFIG } from '../tokens.js';
import type { AuthedRequest } from './request-context.js';

export type RateBucket = 'search' | 'ask';
const RATE_BUCKET = 'rate-bucket';
export const RateLimit = (bucket: RateBucket) => SetMetadata(RATE_BUCKET, bucket);

/**
 * Fixed one-minute window per (user, bucket), in memory. Enough for one
 * instance; move the counters to Redis before running several.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const bucket = this.reflector.get<RateBucket | undefined>(RATE_BUCKET, ctx.getHandler());
    if (!bucket) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const limit = bucket === 'ask' ? this.cfg.RATE_LIMIT_ASK_PER_MIN : this.cfg.RATE_LIMIT_SEARCH_PER_MIN;
    const key = `${bucket}:${req.userId ?? req.ip}`;
    const now = Date.now();

    let w = this.windows.get(key);
    if (!w || now - w.start >= 60_000) {
      w = { start: now, count: 0 };
      this.windows.set(key, w);
      if (this.windows.size > 10_000) this.evict(now);
    }
    w.count += 1;

    const res = ctx.switchToHttp().getResponse<Response>();
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - w.count)));
    if (w.count > limit) {
      res.setHeader('Retry-After', String(Math.ceil((w.start + 60_000 - now) / 1000)));
      throw new HttpException('rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }

  private evict(now: number): void {
    for (const [k, w] of this.windows) if (now - w.start >= 60_000) this.windows.delete(k);
  }
}
