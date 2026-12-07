import { query } from '../config/db.js';
import { logger } from './logger.js';

/**
 * Mobile push via Expo's push service (https://exp.host). No server key is needed here: Expo forwards to FCM/APNs
 * using the credentials stored on the EAS project. Failures never break the caller — push is best-effort.
 */
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const TOKEN_RE = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$/;

export const isPushToken = (t: string) => TOKEN_RE.test(t);

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  channelId?: string;
  categoryId?: string;
  ttl?: number;
  priority?: 'default' | 'normal' | 'high';
  sound?: 'default' | null;
}

export async function saveToken(userId: string, token: string, platform: 'android' | 'ios') {
  await query(
    `INSERT INTO push_tokens (token, user_id, platform) VALUES ($1, $2, $3)
     ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform, last_seen_at = now()`,
    [token, userId, platform],
  );
}

export async function removeToken(userId: string, token: string) {
  await query('DELETE FROM push_tokens WHERE token = $1 AND user_id = $2', [token, userId]);
}

export async function hasTokens(userId: string) {
  const { rows } = await query<{ n: number }>('SELECT count(*)::int AS n FROM push_tokens WHERE user_id = $1', [userId]);
  return (rows[0]?.n ?? 0) > 0;
}

/** Send to every device of the user. Tokens Expo reports as DeviceNotRegistered are dropped. */
export async function pushToUser(userId: string, msg: PushMessage) {
  try {
    const { rows } = await query<{ token: string }>('SELECT token FROM push_tokens WHERE user_id = $1', [userId]);
    if (!rows.length) return;
    const messages = rows.map((r) => ({
      to: r.token,
      title: msg.title,
      body: msg.body,
      data: msg.data ?? {},
      channelId: msg.channelId,
      categoryId: msg.categoryId,
      ttl: msg.ttl,
      priority: msg.priority ?? 'high',
      sound: msg.sound === null ? undefined : 'default',
    }));
    const res = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(8000),
    });
    const out = (await res.json().catch(() => null)) as { data?: { status: string; details?: { error?: string } }[] } | null;
    const dead = (out?.data ?? []).map((t, i) => (t.details?.error === 'DeviceNotRegistered' ? rows[i]?.token : null)).filter(Boolean);
    if (dead.length) await query('DELETE FROM push_tokens WHERE token = ANY($1)', [dead]);
  } catch (err) {
    logger.warn({ err }, 'push send failed');
  }
}
