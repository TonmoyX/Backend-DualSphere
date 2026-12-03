import { getSettings } from '../services/settings.service.js';
import { forbidden } from './errors.js';

/** When the site requires a verified email (default: on), unverified accounts can read but not post/message/add friends. */
export function assertVerifiedEmail(user: { isVerified: boolean }, action = 'do this') {
  if (getSettings().features.requireEmailVerification && !user.isVerified) {
    throw forbidden('EMAIL_NOT_VERIFIED', `Verify your email to ${action} — check your inbox for the link`);
  }
}
