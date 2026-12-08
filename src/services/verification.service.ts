import { one, query, tx } from '../config/db.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { emit } from '../lib/realtime.js';
import type { AuthUser } from '../types/index.js';
import { auditService } from './audit.service.js';
import { notificationService } from './notification.service.js';

/**
 * Verification badge. People apply from their settings; staff with `users.manage` approve or decline the request —
 * or grant / remove the badge directly from the user page without any request (adminService.updateUser).
 * Verifying an email no longer gives the badge.
 */
export const VERIFICATION_CATEGORIES = ['creator', 'public_figure', 'business', 'organization', 'journalist', 'other'] as const;
export type VerificationCategory = (typeof VERIFICATION_CATEGORIES)[number];
const REAPPLY_DAYS = 7; // after a declined request

export interface VerificationInput {
  fullName: string;
  category: VerificationCategory;
  reason: string;
  links?: string[];
}

const serializeRequest = (r: any) => ({
  id: r.id as string,
  fullName: r.full_name as string,
  category: r.category as VerificationCategory,
  reason: r.reason as string,
  links: (r.links ?? []) as string[],
  status: r.status as 'pending' | 'approved' | 'rejected',
  adminNote: (r.admin_note ?? null) as string | null,
  createdAt: new Date(r.created_at).toISOString(),
  reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
});

export const verificationService = {
  /** The person's own badge status + their latest request. */
  async status(userId: string) {
    const u = await one<{ is_verified: boolean; email_verified: boolean }>('SELECT is_verified, email_verified FROM users WHERE id = $1', [userId]);
    if (!u) throw notFound('User');
    const last = await one('SELECT * FROM verification_requests WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [userId]);
    let nextApplyAt: string | null = null;
    if (last?.status === 'rejected' && last.reviewed_at) {
      const t = new Date(last.reviewed_at).getTime() + REAPPLY_DAYS * 86_400_000;
      if (t > Date.now()) nextApplyAt = new Date(t).toISOString();
    }
    const canApply = !u.is_verified && u.email_verified && last?.status !== 'pending' && !nextApplyAt;
    return { isVerified: u.is_verified, emailVerified: u.email_verified, request: last ? serializeRequest(last) : null, canApply, nextApplyAt };
  },

  async apply(user: AuthUser, input: VerificationInput) {
    const s = await this.status(user.id);
    if (s.isVerified) throw badRequest('ALREADY_VERIFIED', 'Your account is already verified');
    if (!s.emailVerified) throw forbidden('EMAIL_NOT_VERIFIED', 'Verify your email before applying');
    if (s.request?.status === 'pending') throw conflict('ALREADY_PENDING', 'Your request is already being reviewed');
    if (s.nextApplyAt) throw badRequest('TOO_SOON', `You can apply again after ${new Date(s.nextApplyAt).toLocaleDateString()}`);
    const links = [...new Set((input.links ?? []).map((l) => l.trim()).filter(Boolean))].slice(0, 5);
    const row = await one(
      `INSERT INTO verification_requests (user_id, full_name, category, reason, links) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [user.id, input.fullName.trim(), input.category, input.reason.trim(), links],
    );
    emit.staff('admin:verification', { username: user.username }); // live toast in the admin panel
    return serializeRequest(row);
  },

  async list(status: 'pending' | 'approved' | 'rejected' | 'all', page: number, limit: number) {
    const where = status === 'all' ? '' : 'WHERE r.status = $3';
    const params: unknown[] = [limit, (page - 1) * limit];
    if (status !== 'all') params.push(status);
    const { rows } = await query(
      `SELECT r.*, u.username, u.display_name, u.avatar_url, u.created_at AS joined_at, u.is_verified, u.email_verified,
              (SELECT count(*) FROM posts p WHERE p.author_id = u.id AND p.deleted_at IS NULL)::int AS post_count,
              (SELECT count(*) FROM follows f WHERE f.followee_id = u.id)::int AS followers,
              rv.username AS reviewer
         FROM verification_requests r
         JOIN users u ON u.id = r.user_id
         LEFT JOIN users rv ON rv.id = r.reviewed_by
         ${where}
        ORDER BY (r.status = 'pending') DESC, r.created_at DESC
        LIMIT $1 OFFSET $2`,
      params,
    );
    const total = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM verification_requests r ${status === 'all' ? '' : 'WHERE r.status = $1'}`,
      status === 'all' ? [] : [status],
    );
    return {
      items: rows.map((r) => ({
        ...serializeRequest(r),
        reviewer: r.reviewer ?? null,
        user: {
          id: r.user_id, username: r.username, displayName: r.display_name, avatarUrl: r.avatar_url,
          joinedAt: new Date(r.joined_at).toISOString(), isVerified: r.is_verified, emailVerified: r.email_verified,
          postCount: r.post_count, followers: r.followers,
        },
      })),
      total: total?.n ?? 0,
    };
  },

  async pendingCount() {
    const r = await one<{ n: number }>(`SELECT count(*)::int AS n FROM verification_requests WHERE status = 'pending'`);
    return { pending: r?.n ?? 0 };
  },

  /** Approve (gives the badge) or decline a request. */
  async decide(id: string, actor: AuthUser, decision: 'approve' | 'reject', note?: string) {
    const req = await one<{ id: string; user_id: string; status: string }>('SELECT id, user_id, status FROM verification_requests WHERE id = $1', [id]);
    if (!req) throw notFound('Request');
    if (req.status !== 'pending') throw conflict('ALREADY_DECIDED', 'This request was already reviewed');
    const approve = decision === 'approve';
    await tx(async (c) => {
      await c.query(
        `UPDATE verification_requests SET status = $2, admin_note = $3, reviewed_by = $4, reviewed_at = now() WHERE id = $1`,
        [id, approve ? 'approved' : 'rejected', note?.trim() || null, actor.id],
      );
      if (approve) await c.query('UPDATE users SET is_verified = true WHERE id = $1', [req.user_id]);
      await auditService.log({
        actorId: actor.id, actorRole: actor.role, action: approve ? 'VERIFICATION_APPROVE' : 'VERIFICATION_REJECT',
        targetId: req.user_id, targetType: 'user', metadata: { requestId: id, note: note?.trim() || null },
      }, c);
    });
    await notificationService.create({
      userId: req.user_id,
      type: 'system',
      message: approve
        ? `Your account is now verified ✓${note?.trim() ? ` — ${note.trim()}` : ''}`
        : `Your verification request wasn't approved${note?.trim() ? `: ${note.trim()}` : '.'} You can apply again in ${REAPPLY_DAYS} days.`,
    }).catch(() => {});
    return { ok: true };
  },

  /** Staff granted / removed the badge directly: close any open request and tell the person. */
  async afterDirectChange(userId: string, actor: AuthUser, verified: boolean) {
    if (verified) {
      await query(
        `UPDATE verification_requests SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE user_id = $1 AND status = 'pending'`,
        [userId, actor.id],
      );
    }
    await notificationService.create({
      userId,
      type: 'system',
      message: verified ? 'Your account is now verified ✓' : 'The verification badge was removed from your account.',
    }).catch(() => {});
  },
};
