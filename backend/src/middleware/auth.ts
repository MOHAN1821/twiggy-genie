import type { NextFunction, Request, Response } from 'express';
import { verifyToken } from '../services/authService.js';
import { Errors } from '../utils/errors.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

export function bearerToken(req: Request): string | null {
  const h = req.headers.authorization;
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : null;
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = bearerToken(req);
  if (!token) return next(Errors.unauthorized());
  try {
    req.userId = await verifyToken(token);
    next();
  } catch (e) {
    next(e);
  }
}

export function uid(req: Request): string {
  if (!req.userId) throw Errors.unauthorized();
  return req.userId;
}
