/**
 * Outgoing email (verification + password reset).
 *  - SMTP via nodemailer when SMTP_HOST is configured.
 *  - Otherwise, only if EMAIL_DEV_MODE is on (default on outside production), nothing is sent: the link is returned
 *    to the caller and shown on screen, labelled "Development mode — no email was sent".
 *  - With neither, callers get 503 EMAIL_NOT_CONFIGURED. We never claim an email was sent when it was not.
 */
import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

const smtpConfigured = () => !!env.SMTP_HOST;
export const emailDevMode = () => !smtpConfigured() && (env.EMAIL_DEV_MODE ?? env.NODE_ENV !== 'production');

export function emailConfig() {
  return {
    smtp: smtpConfigured(),
    devMode: emailDevMode(),
    available: smtpConfigured() || emailDevMode(),
    verificationRequired: env.REQUIRE_EMAIL_VERIFICATION,
  };
}

let transporter: Transporter | null = null;
function smtp(): Transporter {
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  return transporter;
}

export interface SentEmail {
  delivery: 'email' | 'dev';
  /** only in development mode */
  devLink?: string;
  notice?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export async function sendLinkEmail(to: string, kind: 'verify' | 'reset', link: string, name?: string): Promise<SentEmail> {
  const cfg = emailConfig();
  if (!cfg.available) throw new AppError('EMAIL_NOT_CONFIGURED', 'Email is not available: no email provider is configured.', 503);
  if (!cfg.smtp) {
    logger.info({ to: to.replace(/^(.).*(@.*)$/, '$1***$2'), kind }, 'Email link issued in development mode (no email sent)');
    return { delivery: 'dev', devLink: link, notice: 'Development mode — no email was sent. Use this link.' };
  }
  const hello = name ? `Hi ${name},` : 'Hi,';
  const [subject, line, button, expiry] =
    kind === 'verify'
      ? ['Verify your Twiggy email', 'Please confirm this email address for your Twiggy account.', 'Verify email', 'This link expires in 24 hours.']
      : ['Reset your Twiggy password', 'We received a request to reset your Twiggy password. If it was not you, ignore this email.', 'Reset password', 'This link expires in 30 minutes and can be used once.'];
  try {
    await smtp().sendMail({
      from: env.EMAIL_FROM,
      to,
      subject,
      text: `${hello}\n\n${line}\n\n${button}: ${link}\n\n${expiry}\n\n— Twiggy`,
      html: `<p>${esc(hello)}</p><p>${esc(line)}</p><p><a href="${esc(link)}" style="background:#ea580c;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">${button}</a></p><p style="color:#78716c;font-size:13px">${expiry}<br>Or open: ${esc(link)}</p>`,
    });
  } catch (e) {
    logger.error({ err: (e as Error).message }, 'SMTP send failed');
    throw new AppError('EMAIL_FAILED', 'Could not send the email. Please try again later.', 502);
  }
  return { delivery: 'email' };
}
