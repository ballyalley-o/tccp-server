import nodemailer, { type SentMessageInfo } from 'nodemailer'
import GLOBAL from '@config/global.config'

// Do not import the application here: importing it initializes route/session
// dependencies. Propagate delivery errors so callers never report false success.
const transporter = nodemailer.createTransport({ ...GLOBAL.MAIL, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 })
const sendEmail = async (options: IEmailOptions) => {
  const result: SentMessageInfo = await transporter.sendMail({
    from: GLOBAL.MAIL_FROM, to: options.email, subject: options.subject,
    text: options.message, html: typeof options.html === 'string' ? options.html : undefined
  })
  if (Array.isArray(result.rejected) && result.rejected.length) throw new Error('Email recipient rejected')
  return result
}
export default sendEmail
