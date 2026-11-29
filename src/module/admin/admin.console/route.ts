import { Router, type RequestHandler } from 'express'
import rateLimit from 'express-rate-limit'
import { z } from 'zod'
import AuthUser from '@module/auth/auth.user/model/AuthUser'
import AuthRole from '@module/auth/auth.role/model/AuthRole'
import { protect } from '@common/security/protect'
import { authorizeAction } from '@common/security/guard'
import { AdminToken, SecurityAudit } from './models'
import { changeUser, consumeToken, deliveryResult, fail, issueToken, makeToken, revokeInvitation } from './service'
import { deliver, securityLink } from './mail'
import { email, escapeRegex, objectId, pageQuery, password, reason, token, tokenFields, userFields } from './validation'

const router = Router()
// Cookie-authenticated mutations require a same-origin request or an explicit
// configured browser origin; non-browser integrations use Authorization: Bearer.
export const mutationOrigin: RequestHandler = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || !req.cookies?.token) return next()
  const allowed = (process.env.CORS_ALLOWED_ORIGIN || '').split(',').map(v => v.trim())
  const origin = req.get('origin')
  if (!origin || !allowed.includes(origin)) return res.status(403).json({ success: false, message: 'A trusted Origin is required for cookie-authenticated security actions' })
  next()
}
const validateBody = (schema: z.ZodType): RequestHandler => (req, res, next) => {
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ success: false, message: 'Invalid request body', details: parsed.error.issues.map(({ path, message }) => ({ path, message })) })
  req.body = parsed.data
  next()
}
const identifier: RequestHandler = (req, res, next) => objectId.safeParse(req.params.id).success ? next() : res.status(400).json({ success: false, message: 'Invalid ID' })
export const adminLimiter = rateLimit({ windowMs: 15 * 60000, limit: 20, standardHeaders: 'draft-7', legacyHeaders: false, handler: (_req, res) => { res.status(429).json({ success: false, message: 'Too many security requests; retry later' }) } })
const safe = (work: RequestHandler): RequestHandler => (req, res, next) => { Promise.resolve(work(req, res, next)).catch(next) }
const ok = (res: any, data: unknown = {}) => res.json({ success: true, data })

router.post('/trainer-invitations/accept', adminLimiter, validateBody(z.object({ token, password, username: z.string().trim().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/) }).strict()), safe(async (req, res) => {
  ok(res, await consumeToken('trainer_invitation', req.body.token, req.body.password, req.body.username))
}))
router.post('/security/reset-password', adminLimiter, validateBody(z.object({ token, password }).strict()), safe(async (req, res) => {
  ok(res, await consumeToken('password_reset', req.body.token, req.body.password))
}))

router.use(protect, authorizeAction('manage:any'), mutationOrigin)
router.get('/users', safe(async (req, res) => {
  const { page, limit, search, role, status } = pageQuery.extend({ search: z.string().trim().max(100).optional(), role: objectId.optional(), status: z.enum(['active', 'suspended', 'archived', 'pending_deletion', 'deleted']).optional() }).strict().parse(req.query)
  const filter: any = {}
  if (role) filter.role = role
  if (status) filter.status = status
  if (search) filter.$or = ['firstname', 'lastname', 'email', 'username'].map(field => ({ [field]: { $regex: escapeRegex(search), $options: 'i' } }))
  const [data, total] = await Promise.all([AuthUser.find(filter).select(userFields).populate('role', '_id name label').sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(), AuthUser.countDocuments(filter)])
  res.json({ success: true, data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } })
}))
router.get('/users/:id', identifier, safe(async (req, res) => {
  const user = await AuthUser.findById(req.params.id).select(userFields).populate('role', '_id name label').lean()
  if (!user) return fail('User not found', 404)
  ok(res, user)
}))
router.get('/roles', safe(async (_req, res) => { ok(res, await AuthRole.find({ archivedAt: null }).select('_id name label actions').sort({ name: 1 }).lean()) }))
router.patch('/users/:id/role', identifier, adminLimiter, validateBody(z.object({ role: objectId, reason }).strict()), safe(async (req, res) => {
  ok(res, await changeUser(req.user.id, req.params.id, { role: req.body.role }, req.body.reason))
}))
router.patch('/users/:id/status', identifier, adminLimiter, validateBody(z.object({ status: z.enum(['active', 'suspended']), reason }).strict()), safe(async (req, res) => {
  ok(res, await changeUser(req.user.id, req.params.id, { status: req.body.status }, req.body.reason))
}))
router.post('/users/:id/revoke-sessions', identifier, adminLimiter, validateBody(z.object({ reason }).strict()), safe(async (req, res) => {
  ok(res, await changeUser(req.user.id, req.params.id, { revoke: true }, req.body.reason))
}))
const issueAndDeliver = async (req: any, res: any, purpose: 'trainer_invitation' | 'password_reset', data: any, expectedHash?: string) => {
  const raw = makeToken()
  const link = securityLink(purpose, raw) // check configuration before mutating account/token state
  const record = await issueToken(req.user.id, purpose, data, raw, req.body.reason, expectedHash)
  try { await deliver(record.email, purpose, link) } catch {
    await deliveryResult(String(record._id), raw, false, req.user.id)
    return fail('Security email delivery failed; retry the action', 502)
  }
  await deliveryResult(String(record._id), raw, true, req.user.id)
  const result = await AdminToken.findById(record._id).select(tokenFields).lean()
  res.status(201).json({ success: true, data: result })
}
router.post('/users/:id/password-reset', identifier, adminLimiter, validateBody(z.object({ reason }).strict()), safe(async (req, res) => {
  await issueAndDeliver(req, res, 'password_reset', { email: '', user: req.params.id })
}))
router.get('/trainer-invitations', safe(async (req, res) => {
  const { page, limit } = pageQuery.strict().parse(req.query)
  const filter = { purpose: 'trainer_invitation' }
  const [data, total] = await Promise.all([AdminToken.find(filter).select(tokenFields).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(), AdminToken.countDocuments(filter)])
  res.json({ success: true, data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } })
}))
router.post('/trainer-invitations', adminLimiter, validateBody(z.object({ email, firstname: z.string().trim().min(3).max(60), lastname: z.string().trim().max(60).default(''), reason }).strict()), safe(async (req, res) => {
  await issueAndDeliver(req, res, 'trainer_invitation', { email: req.body.email, firstname: req.body.firstname, lastname: req.body.lastname })
}))
router.post('/trainer-invitations/:id/resend', identifier, adminLimiter, validateBody(z.object({ reason }).strict()), safe(async (req, res) => {
  const invitation = await AdminToken.findOne({ _id: req.params.id, purpose: 'trainer_invitation', state: { $in: ['sent', 'failed', 'pending'] } }).select('+tokenHash').lean()
  if (!invitation) return fail('Pending invitation not found', 404)
  await issueAndDeliver(req, res, 'trainer_invitation', { email: invitation.email, firstname: invitation.firstname, lastname: invitation.lastname }, invitation.tokenHash)
}))
router.post('/trainer-invitations/:id/revoke', identifier, adminLimiter, validateBody(z.object({ reason }).strict()), safe(async (req, res) => { await revokeInvitation(req.user.id, req.params.id, req.body.reason); ok(res) }))
router.get('/audit-logs', safe(async (req, res) => {
  const { page, limit, actor, target } = pageQuery.extend({ actor: objectId.optional(), target: z.string().max(100).optional() }).strict().parse(req.query)
  const filter = { ...(actor ? { actor } : {}), ...(target ? { target } : {}) }
  const [data, total] = await Promise.all([SecurityAudit.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(), SecurityAudit.countDocuments(filter)])
  res.json({ success: true, data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } })
}))
// Zod query failures are client errors, with no raw body/token in the response.
router.use((err: any, _req: any, res: any, next: any) => {
  if (err instanceof z.ZodError) return res.status(400).json({ success: false, message: 'Invalid query' })
  if (err?.code === 11000) return res.status(409).json({ success: false, message: 'Account or invitation already exists' })
  const status = err?.statusCode
  if (Number.isInteger(status) && status >= 400 && status < 600) return res.status(status).json({ success: false, message: err.message })
  res.status(500).json({ success: false, message: 'Security operation failed' })
})
export default router
