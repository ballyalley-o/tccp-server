import { jest } from '@jest/globals'
const sendMail = jest.fn<(...args: any[]) => Promise<any>>()
jest.unstable_mockModule('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }))
const { default: sendEmail } = await import('../common/util/send-email')
const options = { email: 'recipient@example.test', subject: 'Test', message: 'Security link' }
beforeEach(() => sendMail.mockReset())
test('security email utility sends exactly once and propagates errors', async () => {
  sendMail.mockResolvedValueOnce({ accepted: [options.email], rejected: [] })
  await sendEmail(options)
  expect(sendMail).toHaveBeenCalledTimes(1)
  expect(sendMail.mock.calls[0][0]).toMatchObject({ to: options.email, text: options.message })
  sendMail.mockRejectedValueOnce(new Error('SMTP failure'))
  await expect(sendEmail(options)).rejects.toThrow('SMTP failure')
  expect(sendMail).toHaveBeenCalledTimes(2)
})
test('recipient rejection is a delivery failure', async () => {
  sendMail.mockResolvedValueOnce({ rejected: [options.email] })
  await expect(sendEmail(options)).rejects.toThrow('Email recipient rejected')
})
