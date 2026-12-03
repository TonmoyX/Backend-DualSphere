import { promises as dns } from 'dns';
import { badRequest } from './errors.js';

/**
 * Sign-up only accepts addresses that can really receive mail:
 *  1. not a known disposable / throw-away inbox, and
 *  2. the domain publishes MX records (it actually accepts email).
 * The final proof is still the verification link (see requireEmailVerification).
 */

// Common disposable / temporary inbox providers (lower-case domains; subdomains are matched too)
const DISPOSABLE = new Set([
  '0-mail.com', '10minutemail.com', '10minutemail.net', '10minutemail.co.uk', '20minutemail.com', '33mail.com', 'anonaddy.me',
  'burnermail.io', 'byom.de', 'charter.net.temp', 'cool.fr.nf', 'courriel.fr.nf', 'deadaddress.com', 'discard.email', 'discardmail.com',
  'disposablemail.com', 'dispostable.com', 'dropmail.me', 'emailondeck.com', 'emailfake.com', 'emailtemporanea.com', 'fakeinbox.com',
  'fakemail.net', 'fakemailgenerator.com', 'getairmail.com', 'getnada.com', 'grr.la', 'guerrillamail.biz', 'guerrillamail.com',
  'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com', 'harakirimail.com',
  'inboxkitten.com', 'incognitomail.org', 'jetable.org', 'jourrapide.com', 'mail-temp.com', 'mail.tm', 'mail7.io', 'mailcatch.com',
  'maildrop.cc', 'mailinator.com', 'mailinator.net', 'mailinator2.com', 'mailnesia.com', 'mailpoof.com', 'mailsac.com', 'mailtemp.net',
  'mintemail.com', 'moakt.com', 'mohmal.com', 'mt2015.com', 'mytemp.email', 'nada.email', 'nowmymail.com', 'owlymail.com',
  'pokemail.net', 'rcpt.at', 'sharklasers.com', 'spam4.me', 'spamgourmet.com', 'spambox.us', 'spamex.com', 'tafmail.com', 'temp-mail.io',
  'temp-mail.org', 'tempail.com', 'tempemail.co', 'tempinbox.com', 'tempmail.com', 'tempmail.dev', 'tempmail.net', 'tempmail.plus',
  'tempmailo.com', 'tempmailaddress.com', 'tempr.email', 'throwawaymail.com', 'tmail.ws', 'tmailor.com', 'tmpmail.net', 'tmpmail.org',
  'trashmail.com', 'trashmail.de', 'trashmail.net', 'trbvm.com', 'vomoto.com', 'wegwerfmail.de', 'yopmail.com', 'yopmail.fr',
  'yopmail.net', 'zetmail.com', 'example.com', 'example.org', 'example.net', 'test.com', 'invalid', 'localhost',
]);

function isDisposable(domain: string) {
  const parts = domain.split('.');
  for (let i = 0; i < parts.length - 1; i++) if (DISPOSABLE.has(parts.slice(i).join('.'))) return true;
  return DISPOSABLE.has(domain);
}

async function acceptsMail(domain: string): Promise<boolean | 'unknown'> {
  try {
    const mx = await Promise.race([
      dns.resolveMx(domain),
      new Promise<never>((_, reject) => setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), 4000)),
    ]);
    // A "null MX" (RFC 7505: exchange ".") means the domain explicitly accepts no mail
    return mx.some((r) => r.exchange && r.exchange !== '.');
  } catch (err: any) {
    // The domain doesn't exist or has no MX → can't receive mail
    if (['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ESERVFAIL'].includes(err?.code)) return false;
    return 'unknown'; // DNS hiccup/timeout: don't block a real person — the verification link is the final check
  }
}

export async function assertDeliverableEmail(email: string) {
  const domain = email.split('@')[1]?.toLowerCase().trim();
  if (!domain || !domain.includes('.')) throw badRequest('INVALID_EMAIL', 'Enter a valid email address');
  if (isDisposable(domain)) throw badRequest('DISPOSABLE_EMAIL', 'Temporary or disposable email addresses aren’t allowed. Use your real email.');
  if ((await acceptsMail(domain)) === false) throw badRequest('EMAIL_DOMAIN_INVALID', `“${domain}” can’t receive email. Check the address and try again.`);
}
