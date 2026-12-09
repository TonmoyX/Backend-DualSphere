import type { NextFunction, Request, Response } from 'express';
import { corsOrigins, env, isProd } from '../config/env.js';
import { forbidden, AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { getSettings } from '../services/settings.service.js';
import { isStaff } from './rbac.middleware.js';

/**
 * CSRF defence (layered on top of SameSite cookies): state-changing requests that
 * carry an Origin header must come from a whitelisted origin.
 */
export function originGuard(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && !corsOrigins.includes(origin)) throw forbidden('BAD_ORIGIN', 'Origin not allowed');
  next();
}

/**
 * The visitor's real address. Render serves every app through Cloudflare and then its own proxy, so req.ip is an
 * edge address shared by many unrelated people: they'd all share one rate-limit bucket (one busy edge → everyone
 * gets "Too many requests", e.g. a chat photo that fails to send) and one honeypot block. Cloudflare sets
 * CF-Connecting-IP to the visitor's address and overwrites any value a client sends.
 */
const trustCf = env.TRUST_CF_IP ? env.TRUST_CF_IP === 'true' : isProd;
const IP_TEXT = /^[0-9a-f:.]{2,45}$/i;
export function realClientIp(req: Request, _res: Response, next: NextFunction) {
  const cf = req.headers['cf-connecting-ip'];
  if (trustCf && typeof cf === 'string' && IP_TEXT.test(cf)) Object.defineProperty(req, 'ip', { value: cf, configurable: true, enumerable: true });
  next();
}

// ── Honeypot: scanners hitting bait paths get blocked for an hour ──
const blocked = new Map<string, number>();
const BAIT = [/^\/wp-(login|admin)/i, /^\/\.env/, /^\/\.git/, /^\/phpmyadmin/i, /\.php$/i, /^\/api\/v1\/admin\/login$/];

// Never block loopback/private addresses: behind a proxy without TRUST_PROXY every visitor
// would share the proxy's IP, and one scanner would lock everyone out.
const PRIVATE_IP = /^(::1|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::ffff:(127|10|192\.168)\.|fc|fd)/i;

export function honeypot(req: Request, res: Response, next: NextFunction) {
  const ip = req.ip ?? '';
  const until = blocked.get(ip);
  if (until && until > Date.now()) return res.status(403).end();
  if (BAIT.some((r) => r.test(req.path))) {
    if (!PRIVATE_IP.test(ip)) blocked.set(ip, Date.now() + 60 * 60 * 1000);
    logger.warn({ path: req.path }, 'Honeypot triggered — IP blocked for 1h');
    return res.status(404).end();
  }
  next();
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of blocked) if (v < now) blocked.delete(k);
}, 10 * 60 * 1000).unref();

/**
 * Maintenance mode: the whole API is closed to non-staff — reads included, so no feed, profiles or messages leak
 * through stale web tabs or the mobile app. Only what's needed to sign in, read the site settings (clients use them
 * to show the maintenance screen) and run the admin/moderation panels stays open.
 */
const MAINTENANCE_OPEN = [
  '/api/v1/auth', '/api/v1/settings', '/api/v1/admin', '/api/v1/moderation', '/health',
  '/api/v1/account/suspension', // a suspended user can still see why and appeal
];
export function maintenanceGuard(req: Request, res: Response, next: NextFunction) {
  const f = getSettings().features;
  if (!f.maintenanceMode || req.method === 'OPTIONS') return next();
  if (MAINTENANCE_OPEN.some((p) => req.path === p || req.path.startsWith(`${p}/`))) return next();
  if (isStaff(req.user?.role)) return next();
  res.set('Retry-After', '120');
  throw new AppError(503, 'MAINTENANCE', f.maintenanceMessage);
}
