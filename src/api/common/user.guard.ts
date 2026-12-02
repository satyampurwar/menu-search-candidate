import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { AuthedRequest } from './request-context.js';

const USER_ID = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Demo authentication: the caller's id comes from the x-user-id header. A real
 * deployment swaps this guard for JWT/session verification; nothing
 * downstream changes because everything reads req.userId.
 */
@Injectable()
export class UserGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();
    const header = req.header('x-user-id');
    if (!header || !USER_ID.test(header)) throw new UnauthorizedException('x-user-id header required');
    req.userId = header;
    return true;
  }
}
