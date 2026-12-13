import { timingSafeEqual } from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { ApiError } from './errorHandler';

function keysMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function requireApiKey(req: Request, _res: Response, next: NextFunction) {
  const expectedKey = process.env['API_KEY'];

  if (!expectedKey) {
    if (process.env['NODE_ENV'] === 'production') {
      throw new ApiError(503, 'Server authentication is not configured', {
        code: 'AUTH_NOT_CONFIGURED',
      });
    }
    return next();
  }

  const header = req.headers['x-api-key'];
  const providedKey = Array.isArray(header) ? header[0] : header;

  if (!providedKey || !keysMatch(providedKey, expectedKey)) {
    throw new ApiError(401, 'Unauthorized: Invalid or missing API key', {
      code: 'INVALID_API_KEY',
    });
  }

  next();
}
