import { z } from 'zod'
import type { RequestHandler } from 'express'
import rateLimit from 'express-rate-limit'
import { email, password, token } from '@module/admin/admin.console/validation'
export const authLimiter = rateLimit({ windowMs: 15 * 60000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false })
export const profile = z.object({
  firstname: z.string().trim().min(3).max(60).optional(), lastname: z.string().trim().max(60).optional(),
  username: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  avatar: z.string().max(255).optional(), location: z.string().max(255).optional()
}).strict()
export const registration = z.object({
  firstname: z.string().trim().min(3).max(60), lastname: z.string().trim().max(60).default(''),
  username: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/), email, password,
  location: z.string().max(255).optional()
}).strict()
export const input = (schema: z.ZodType): RequestHandler => (req, res, next) => {
  const result = schema.safeParse(req.body)
  if (!result.success) return res.status(400).json({ success: false, message: 'Invalid request body' })
  req.body = result.data
  next()
}
export const forgotInput = input(z.object({ email }).strict())
export const passwordInput = input(z.object({ currentPassword: z.string().min(1).max(1024), password }).strict())
export const resetInput: RequestHandler = (req, res, next) => {
  if (!token.safeParse(req.params.resetToken).success) return res.status(400).json({ success: false, message: 'Invalid token' })
  return input(z.object({ password }).strict())(req, res, next)
}
export const authErrors: import('express').ErrorRequestHandler = (err, _req, res, _next) => {
  res.status(err.statusCode || 500).json({ success: false, message: err.statusCode ? err.message : 'Account operation failed' })
}
