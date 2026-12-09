import { createHash } from 'crypto';
import { one, query, tx } from '../config/db.js';
import { env } from '../config/env.js';
import { aesDecryptBytes, aesEncryptBytes, hmacHex } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { emit } from '../lib/realtime.js';
import type { AuthUser } from '../types/index.js';
import { auditService } from './audit.service.js';
import { sniff } from './media.service.js';
import { notificationService } from './notification.service.js';
import { getSettings } from './settings.service.js';

/**
 * Verification badge. People apply from their settings; staff with `users.manage` approve or decline the request —
 * or grant / remove the badge directly from the user page without any request (adminService.updateUser).
 * Verifying an email no longer gives the badge.
 */
export const VERIFICATION_CATEGORIES = ['creator', 'public_figure', 'business', 'organization', 'journalist', 'other'] as const;
export type VerificationCategory = (typeof VERIFICATION_CATEGORIES)[number];
const REAPPLY_DAYS = 7; // after a declined request

/** ID document: a passport (photo page) or a national ID card (front + back). */
export const DOCUMENT_TYPES = ['passport', 'national_id'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
const DOC_SIDES: Record<DocumentType, ('passport' | 'front' | 'back')[]> = { passport: ['passport'], national_id: ['front', 'back'] };
export const DOC_MAX_BYTES = 8 * 1024 * 1024;
const DOC_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DOC_UNSENT_MAX = 6;   // uploads not yet attached to an application, per person
const DOC_UNSENT_HOURS = 24; // …are deleted after this
// Own sub-key (derived from IDENTITY_ENC_KEY) so ID images never share raw key material with other data.
const DOC_KEY = createHash('sha256').update(hmacHex(env.IDENTITY_ENC_KEY, 'dualsphere/verification-docs/v1')).digest('hex');

export interface VerificationInput {
  fullName: string;
  category: VerificationCategory;
  reason: string;
  links?: string[];
  documentType: DocumentType;
  documentIds: string[];
}

const emailGate = () => getSettings().features.requireEmailVerification;

const serializeRequest = (r: any) => ({
  id: r.id as string,
  fullName: r.full_name as string,
  category: r.category as VerificationCategory,
  reason: r.reason as string,
  links: (r.links ?? []) as string[],
  documentType: (r.document_type ?? null) as DocumentType | null,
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
    const needsEmail = emailGate();
    const canApply = !u.is_verified && (u.email_verified || !needsEmail) && last?.status !== 'pending' && !nextApplyAt;
    return {
      isVerified: u.is_verified, emailVerified: u.email_verified, emailRequired: needsEmail,
      request: last ? serializeRequest(last) : null, canApply, nextApplyAt,
    };
  },

  /** Store one ID image (encrypted). Returns an id to send with the application. */
  async uploadDocument(userId: string, body: unknown) {
    if (!Buffer.isBuffer(body) || body.length === 0) throw badRequest('NO_FILE', 'Choose a photo of your document');
    if (body.length > DOC_MAX_BYTES) throw badRequest('FILE_TOO_LARGE', `The photo must be under ${DOC_MAX_BYTES / 1024 / 1024} MB`);
    const mime = sniff(body);
    if (!mime || !DOC_MIMES.has(mime)) throw badRequest('BAD_FILE', 'Upload a JPG, PNG or WebP photo');
    const enc = aesEncryptBytes(body, DOC_KEY);
    const row = await tx(async (c) => {
      // Drop stale / surplus unsent uploads so nobody can pile images up here.
      await c.query(
        `DELETE FROM verification_documents WHERE user_id = $1 AND request_id IS NULL
           AND (created_at < now() - make_interval(hours => $2)
                OR id NOT IN (SELECT id FROM verification_documents WHERE user_id = $1 AND request_id IS NULL ORDER BY created_at DESC LIMIT $3))`,
        [userId, DOC_UNSENT_HOURS, DOC_UNSENT_MAX - 1],
      );
      const r = await c.query(
        `INSERT INTO verification_documents (user_id, mime, size_bytes, iv, tag, data) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [userId, mime, body.length, enc.iv, enc.tag, enc.data],
      );
      return r.rows[0] as { id: string };
    });
    return { id: row.id };
  },

  /** Staff: the decrypted image (the route audits the view). */
  async readDocument(requestId: string, docId: string) {
    const d = await one<{ mime: string; iv: Buffer; tag: Buffer; data: Buffer; user_id: string; side: string }>(
      'SELECT mime, iv, tag, data, user_id, side FROM verification_documents WHERE id = $1 AND request_id = $2',
      [docId, requestId],
    );
    if (!d) throw notFound('Document');
    return { mime: d.mime, userId: d.user_id, side: d.side, bytes: aesDecryptBytes(d, DOC_KEY) };
  },

  async apply(user: AuthUser, input: VerificationInput) {
    const s = await this.status(user.id);
    if (s.isVerified) throw badRequest('ALREADY_VERIFIED', 'Your account is already verified');
    if (!s.emailVerified && s.emailRequired) throw forbidden('EMAIL_NOT_VERIFIED', 'Verify your email before applying');
    if (s.request?.status === 'pending') throw conflict('ALREADY_PENDING', 'Your request is already being reviewed');
    if (s.nextApplyAt) throw badRequest('TOO_SOON', `You can apply again after ${new Date(s.nextApplyAt).toLocaleDateString()}`);
    const links = [...new Set((input.links ?? []).map((l) => l.trim()).filter(Boolean))].slice(0, 5);
    const sides = DOC_SIDES[input.documentType];
    const ids = [...new Set(input.documentIds)];
    if (ids.length !== sides.length) {
      throw badRequest('DOCUMENTS_REQUIRED', input.documentType === 'passport'
        ? 'Add a photo of your passport\'s photo page'
        : 'Add photos of the front and back of your national ID card');
    }
    const row = await tx(async (c) => {
      const owned = await c.query(
        'SELECT id FROM verification_documents WHERE id = ANY($1::uuid[]) AND user_id = $2 AND request_id IS NULL',
        [ids, user.id],
      );
      if (owned.rowCount !== ids.length) throw badRequest('DOCUMENTS_EXPIRED', 'Your document photos expired — add them again');
      const r = await c.query(
        `INSERT INTO verification_requests (user_id, full_name, category, reason, links, document_type)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [user.id, input.fullName.trim(), input.category, input.reason.trim(), links, input.documentType],
      );
      for (let i = 0; i < ids.length; i++) {
        await c.query('UPDATE verification_documents SET request_id = $1, side = $2 WHERE id = $3', [r.rows[0].id, sides[i], ids[i]]);
      }
      // Leftover unsent uploads aren't needed any more.
      await c.query('DELETE FROM verification_documents WHERE user_id = $1 AND request_id IS NULL', [user.id]);
      return r.rows[0];
    });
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
              (SELECT coalesce(json_agg(json_build_object('id', d.id, 'side', d.side) ORDER BY d.side DESC), '[]'::json)
                 FROM verification_documents d WHERE d.request_id = r.id) AS documents,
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
        documents: (r.documents ?? []) as { id: string; side: 'passport' | 'front' | 'back' }[],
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
      await c.query('DELETE FROM verification_documents WHERE request_id = $1', [id]); // ID images aren't kept after review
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

  /** Staff: erase a request for good (its ID images go with it via ON DELETE CASCADE). The badge itself is untouched. */
  async remove(id: string, actor: AuthUser) {
    const req = await one<{ user_id: string; status: string }>('SELECT user_id, status FROM verification_requests WHERE id = $1', [id]);
    if (!req) throw notFound('Request');
    await tx(async (c) => {
      await c.query('DELETE FROM verification_requests WHERE id = $1', [id]);
      await auditService.log({
        actorId: actor.id, actorRole: actor.role, action: 'VERIFICATION_DELETE',
        targetId: req.user_id, targetType: 'user', metadata: { requestId: id, status: req.status },
      }, c);
    });
    return { ok: true };
  },

  /** Staff granted / removed the badge directly: close any open request and tell the person. */
  async afterDirectChange(userId: string, actor: AuthUser, verified: boolean) {
    if (verified) {
      await query(
        `UPDATE verification_requests SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE user_id = $1 AND status = 'pending'`,
        [userId, actor.id],
      );
      await query('DELETE FROM verification_documents WHERE user_id = $1', [userId]);
    }
    await notificationService.create({
      userId,
      type: 'system',
      message: verified ? 'Your account is now verified ✓' : 'The verification badge was removed from your account.',
    }).catch(() => {});
  },
};

/** Periodic: unsent uploads older than a day, and images left on requests that are no longer pending. */
export async function purgeVerificationDocuments() {
  await query(
    `DELETE FROM verification_documents d
      WHERE (d.request_id IS NULL AND d.created_at < now() - make_interval(hours => $1))
         OR EXISTS (SELECT 1 FROM verification_requests r WHERE r.id = d.request_id AND r.status <> 'pending')`,
    [DOC_UNSENT_HOURS],
  );
}
