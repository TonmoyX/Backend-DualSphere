import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { authLimiter } from '../middleware/rateLimit.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { authService, getSelf } from '../services/auth.service.js';
import { getSettings } from '../services/settings.service.js';
import * as v from '../validators/index.js';

const r = Router();

// Mobile app (X-Client: mobile) can't use HttpOnly cookies the way a browser does: the tokens issued in this request
// are added to the JSON body as { tokens: { accessToken, refreshToken } }. Browsers never get them in the body.
r.use((req, res, next) => {
  if (req.get('x-client') !== 'mobile') return next();
  const json = res.json.bind(res);
  res.json = ((body: unknown) => {
    const tokens = res.locals.tokens;
    if (!tokens) return json(body);
    return json(body && typeof body === 'object' ? { ...(body as object), tokens } : { ok: true, tokens });
  }) as typeof res.json;
  next();
});

r.post('/signup', authLimiter, validate({ body: v.signupSchema }), async (req, res) => {
  res.status(201).json({ user: await authService.signup(req, res, req.body) });
});

r.post('/login', authLimiter, validate({ body: v.loginSchema }), async (req, res) => {
  res.json(await authService.login(req, res, req.body.identifier, req.body.password));
});

r.post('/login/mfa', authLimiter, validate({ body: v.mfaLoginSchema }), async (req, res) => {
  res.json(authService.loginResult(await authService.loginMfa(req, res, req.body.challenge, req.body.code)));
});

r.post('/refresh', async (req, res) => {
  res.json(await authService.refresh(req, res));
});

r.post('/logout', async (req, res) => {
  await authService.logout(req, res);
  res.json({ ok: true });
});

r.get('/me', requireAuth, async (req, res) => {
  res.json({ user: await getSelf(req.user!.id), anonAccountAgeHours: getSettings().limits.anonAccountAgeHours });
});

r.post('/verify-email', validate({ body: v.tokenSchema }), async (req, res) => {
  res.json(await authService.verifyEmail(req.body.token));
});

r.post('/resend-verification', requireAuth, authLimiter, async (req, res) => {
  res.json({ ok: true, ...(await authService.resendVerification(req.user!.id)) });
});

r.post('/forgot-password', authLimiter, validate({ body: v.emailSchema }), async (req, res) => {
  await authService.forgotPassword(req.body.email);
  res.json({ ok: true, message: 'If that email is registered, a reset link is on its way.' });
});

r.post('/reset-password', authLimiter, validate({ body: v.resetPasswordSchema }), async (req, res) => {
  await authService.resetPassword(req.body.token, req.body.password);
  res.json({ ok: true });
});

r.post('/change-password', requireAuth, validate({ body: v.changePasswordSchema }), async (req, res) => {
  await authService.changePassword(req.user!.id, req.user!.sessionId, req.body.currentPassword, req.body.newPassword);
  res.json({ ok: true });
});

r.get('/sessions', requireAuth, async (req, res) => {
  res.json({ sessions: await authService.listSessions(req.user!.id, req.user!.sessionId) });
});

r.delete('/sessions', requireAuth, async (req, res) => {
  await authService.revokeOtherSessions(req.user!.id, req.user!.sessionId);
  res.json({ ok: true });
});

r.delete('/sessions/:id', requireAuth, validate({ params: v.idParam }), async (req, res) => {
  await authService.revokeSession(req.user!.id, req.validated!.params.id);
  res.json({ ok: true });
});

r.post('/mfa/setup', requireAuth, async (req, res) => {
  res.json(await authService.mfaSetup(req.user!.id));
});

r.post('/mfa/enable', requireAuth, validate({ body: v.mfaCodeSchema }), async (req, res) => {
  await authService.mfaEnable(req.user!.id, req.body.code);
  res.json({ ok: true });
});

r.post('/mfa/disable', requireAuth, validate({ body: v.mfaDisableSchema }), async (req, res) => {
  await authService.mfaDisable(req.user!.id, req.body.code, req.body.password);
  res.json({ ok: true });
});

export default r;
