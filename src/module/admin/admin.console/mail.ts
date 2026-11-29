import sendEmail from '@common/util/send-email'
import { fail } from './service'

// Never derive security links from request Host/Origin headers.
export const securityLink = (purpose: string, raw: string) => {
  const configured = purpose === 'trainer_invitation' ? process.env.TRAINER_INVITE_URL : process.env.ADMIN_PASSWORD_RESET_URL
  if (!configured || !process.env.SMTP_HOST || !process.env.FROM_EMAIL) return fail('Security email delivery is not configured', 503)
  let url: URL
  try { url = new URL(configured) } catch { return fail('Invalid security email URL configuration', 503) }
  if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && url.hostname === 'localhost')) fail('Security email URLs must use HTTPS', 503)
  if (url.username || url.password || url.hash || url.search) fail('Security email URL must not include credentials, query or fragment', 503)
  // Fragment avoids placing bearer secrets in web server access logs/referrers.
  url.hash = `token=${raw}`
  return url.toString()
}
export const deliver = async (email: string, purpose: string, link: string) => sendEmail({
  email,
  subject: purpose === 'trainer_invitation' ? 'Your TCCP trainer invitation' : 'Reset your TCCP password',
  message: `${purpose === 'trainer_invitation' ? 'Accept your trainer invitation' : 'Reset your password'}: ${link}\nThis link expires ${purpose === 'trainer_invitation' ? 'in 48 hours' : 'in one hour'}. If you did not expect this email, contact your administrator.`
})
