import { jest } from '@jest/globals'
import express from 'express'
import cookieParser from 'cookie-parser'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

process.env.JWT_SECRET = 'test-only-secret-never-used-in-production'
process.env.JWT_EXP = '1h'
process.env.SMTP_HOST = 'smtp.example.test'
process.env.FROM_EMAIL = 'admin@example.test'
process.env.TRAINER_INVITE_URL = 'https://client.example.test/invite'
process.env.ADMIN_PASSWORD_RESET_URL = 'https://client.example.test/reset'
process.env.CORS_ALLOWED_ORIGIN = 'https://client.example.test'
const mail = jest.fn<(...args: any[]) => Promise<any>>().mockResolvedValue({ accepted: ['recipient'] })
jest.unstable_mockModule('@common/util/send-email', () => ({ default: mail }))
const { default: router, adminLimiter } = await import('../module/admin/admin.console/route')
const { authLimiter } = await import('../module/auth/auth/security-input')
const { default: authRouter } = await import('../module/auth/auth/route/auth.route')
const { default: userRouter } = await import('../module/auth/auth.user/route/auth.user.route')
const { default: roleRouter } = await import('../module/auth/auth.role/route/auth.role.route')
const { default: User } = await import('../module/auth/auth.user/model/AuthUser')
const { default: Role } = await import('../module/auth/auth.role/model/AuthRole')
const { AdminLock, AdminToken, SecurityAudit } = await import('../module/admin/admin.console/models')
const { changeUser, consumeToken, issueToken, deliveryResult, hashToken } = await import('../module/admin/admin.console/service')
const { cache } = await import('../common/util/cache')

jest.setTimeout(120000)
let mongo: MongoMemoryReplSet
let server: Server
let base: string
let admin: any, student: any, adminRole: any, trainerRole: any, studentRole: any
const password = 'VerySecureTestPassword42!'
const sign = (user: any) => jwt.sign({ id: String(user._id), tokenVersion: user.tokenVersion }, process.env.JWT_SECRET!, { expiresIn: '1h' })
const request = async (path: string, method = 'GET', body?: unknown, auth: string | null = sign(admin), headers: Record<string, string> = {}) => {
  const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: response.status, body: await response.json() as any }
}
const deliveredToken = () => /#token=([a-f\d]{64})/.exec(mail.mock.calls.at(-1)![0].message)![1]
const invitation = async () => request('/admin/trainer-invitations', 'POST', { email: 'invite@example.test', firstname: 'Trainer', lastname: 'Test', reason: 'New trainer onboarding' })
beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, binary: { version: process.env.MONGOMS_VERSION || '7.0.14' } })
  await mongoose.connect(mongo.getUri())
  await Promise.all([User.init(), Role.init(), AdminToken.init(), SecurityAudit.init(), AdminLock.init()])
  const app = express()
  app.use(express.json(), cookieParser(), (req: any, _res, next) => { req.t = (key: string) => key; next() })
  app.use('/auth/user', userRouter)
  app.use('/auth/role', roleRouter)
  app.use('/auth', authRouter)
  app.use('/admin', router)
  app.use((err: any, _req: any, res: any, _next: any) => res.status(err.statusCode || 500).json({ message: err.message }))
  server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({})
  cache.clear()
  adminLimiter.resetKey('127.0.0.1')
  authLimiter.resetKey('127.0.0.1')
  mail.mockReset().mockResolvedValue({ accepted: ['recipient'] })
  await AdminLock.create({ _id: 'membership' })
  adminRole = await Role.create({ name: 'admin', actions: ['manage:any'] })
  trainerRole = await Role.create({ name: 'trainer', actions: ['create:course'] })
  studentRole = await Role.create({ name: 'student', actions: [] })
  admin = await User.create({ firstname: 'Admin', lastname: '', username: 'admin', email: 'admin@example.test', password, role: adminRole._id, organization: 'Test Org' })
  student = await User.create({ firstname: 'Student', lastname: '', username: 'student', email: 'student@example.test', password, role: studentRole._id })
})
afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()))
  await mongoose.disconnect()
  if (mongo) await mongo.stop()
})

test('requires authentication and manage:any on all administrative endpoints', async () => {
  for (const path of ['/admin/users', '/admin/roles', '/admin/trainer-invitations', '/admin/audit-logs']) {
    expect((await request(path, 'GET', undefined, null)).status).toBe(401)
    expect((await request(path, 'GET', undefined, sign(student))).status).toBe(403)
  }
  expect((await request(`/admin/users/${student._id}/role`, 'PATCH', { role: trainerRole.id, reason: 'Assign trainer' }, sign(student))).status).toBe(403)
})
test('bounded directory search, safe projections, role/status filters and invalid queries', async () => {
  const result = await request('/admin/users?search=student&limit=1')
  expect(result.body.pagination.total).toBe(1)
  expect(result.body.data[0].role.name).toBe('student')
  expect(JSON.stringify(result.body)).not.toMatch(/password|tokenVersion|resetPassword/)
  expect((await request('/admin/users?search=.*')).body.pagination.total).toBe(0)
  expect((await request('/admin/users?limit=101')).status).toBe(400)
  expect((await request('/admin/users?role=bad')).status).toBe(400)
  expect((await request('/admin/users?search[x]=foo')).status).toBe(400)
  expect((await request('/admin/users/not-an-id')).status).toBe(400)
  expect((await request(`/admin/users?role=${studentRole.id}&status=active`)).body.pagination.total).toBe(1)
})
test('role assignment audits and immediately invalidates old sessions including stale cache', async () => {
  const old = sign(student)
  cache.set(`user:${student.id}`, { ...student.toObject(), role: 'admin', roleActions: ['manage:any'] })
  const result = await request(`/admin/users/${student.id}/role`, 'PATCH', { role: trainerRole.id, reason: 'Promote trainer' })
  expect(result.status).toBe(200)
  expect((await request('/auth/account', 'GET', undefined, old)).status).toBe(401)
  expect((await User.findById(student.id))!.role.toString()).toBe(trainerRole.id)
  expect(await SecurityAudit.countDocuments({ action: 'user.role_changed' })).toBe(1)
  expect((await request(`/admin/users/${student.id}/role`, 'PATCH', { role: new mongoose.Types.ObjectId().toString(), reason: 'Invalid role' })).status).toBe(404)
})
test('suspend, reactivate and revoke sessions; archived accounts cannot be revived', async () => {
  const old = sign(student)
  expect((await request(`/admin/users/${student.id}/status`, 'PATCH', { status: 'suspended', reason: 'Security review' })).status).toBe(200)
  expect((await request('/auth/account', 'GET', undefined, old)).status).toBe(401)
  expect((await request(`/admin/users/${student.id}/status`, 'PATCH', { status: 'active', reason: 'Review complete' })).status).toBe(200)
  const fresh = sign(await User.findById(student.id))
  expect((await request('/auth/account', 'GET', undefined, fresh)).status).toBe(200)
  expect((await request(`/admin/users/${student.id}/revoke-sessions`, 'POST', { reason: 'Session cleanup' })).status).toBe(200)
  expect((await request('/auth/account', 'GET', undefined, fresh)).status).toBe(401)
  await User.updateOne({ _id: student.id }, { status: 'archived', archivedAt: new Date() })
  expect((await request(`/admin/users/${student.id}/status`, 'PATCH', { status: 'active', reason: 'Invalid recovery' })).status).toBe(409)
})
test('self-demotion/suspension and last administrator changes fail; concurrent cross-demotions retain one admin', async () => {
  expect((await request(`/admin/users/${admin.id}/status`, 'PATCH', { status: 'suspended', reason: 'Self suspend' })).status).toBe(409)
  expect((await request(`/admin/users/${admin.id}/role`, 'PATCH', { role: trainerRole.id, reason: 'Self demotion' })).status).toBe(409)
  const other = await User.create({ firstname: 'Other', username: 'other', email: 'other@example.test', password, role: adminRole.id, organization: 'Test' })
  const changes = await Promise.allSettled([
    changeUser(admin.id, other.id, { role: studentRole.id }, 'Concurrent demotion'),
    changeUser(other.id, admin.id, { role: studentRole.id }, 'Concurrent demotion')
  ])
  expect(changes.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(await User.countDocuments({ role: adminRole.id, status: 'active' })).toBe(1)
})
test('invitation sends once, stores only hash, accepts trainer once and never logs secrets', async () => {
  const result = await invitation()
  expect(result.status).toBe(201)
  expect(mail).toHaveBeenCalledTimes(1)
  const raw = deliveredToken()
  const stored = await AdminToken.findById(result.body.data._id).select('+tokenHash')
  expect(stored!.tokenHash).toBe(hashToken(raw))
  expect(stored!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 47 * 3600000)
  expect(JSON.stringify(result.body)).not.toContain(raw)
  expect(result.body.data.tokenHash).toBeUndefined()
  const accepted = await request('/admin/trainer-invitations/accept', 'POST', { token: raw, username: 'newtrainer', password }, null)
  expect(accepted.status).toBe(200)
  const user = await User.findById(accepted.body.data.id).select('+password')
  expect(String(user!.role)).toBe(trainerRole.id)
  expect(await user!.matchPassword(password)).toBe(true)
  expect((await request('/admin/trainer-invitations/accept', 'POST', { token: raw, username: 'newtrainer2', password }, null)).status).toBe(400)
  expect(JSON.stringify(await SecurityAudit.find().lean())).not.toContain(raw)
})
test('resend rotates token; revocation and expiration block acceptance', async () => {
  const result = await invitation()
  const first = deliveredToken()
  expect((await request(`/admin/trainer-invitations/${result.body.data._id}/resend`, 'POST', { reason: 'Retry invitation' })).status).toBe(201)
  const second = deliveredToken()
  expect(first).not.toBe(second)
  await expect(consumeToken('trainer_invitation', first, password, 'trainer1')).rejects.toMatchObject({ statusCode: 400 })
  await AdminToken.updateOne({ _id: result.body.data._id }, { expiresAt: new Date(0) })
  await expect(consumeToken('trainer_invitation', second, password, 'trainer1')).rejects.toMatchObject({ statusCode: 400 })
  await request(`/admin/trainer-invitations/${result.body.data._id}/resend`, 'POST', { reason: 'Renew expiration' })
  const third = deliveredToken()
  expect((await request(`/admin/trainer-invitations/${result.body.data._id}/revoke`, 'POST', { reason: 'Cancel onboarding' })).status).toBe(200)
  await expect(consumeToken('trainer_invitation', third, password, 'trainer1')).rejects.toMatchObject({ statusCode: 400 })
  expect((await request(`/admin/trainer-invitations/${result.body.data._id}/resend`, 'POST', { reason: 'Cannot resend revoked' })).status).toBe(404)
})
test('SMTP failure is auditable and cannot yield a usable token; missing config fails before mutation', async () => {
  mail.mockRejectedValueOnce(new Error('SMTP unavailable'))
  expect((await invitation()).status).toBe(502)
  expect((await AdminToken.findOne())!.state).toBe('failed')
  await expect(consumeToken('trainer_invitation', deliveredToken(), password, 'trainer1')).rejects.toMatchObject({ statusCode: 400 })
  expect(await SecurityAudit.countDocuments({ action: 'security_email.failed' })).toBe(1)
  delete process.env.TRAINER_INVITE_URL
  expect((await invitation()).status).toBe(503)
  process.env.TRAINER_INVITE_URL = 'https://client.example.test/invite'
})
test('invitation refuses existing accounts and concurrent consumption creates one account', async () => {
  expect((await request('/admin/trainer-invitations', 'POST', { email: student.email.toUpperCase(), firstname: 'Trainer', reason: 'Existing account' })).status).toBe(409)
  await invitation()
  const raw = deliveredToken()
  const attempts = await Promise.allSettled([consumeToken('trainer_invitation', raw, password, 'trainer1'), consumeToken('trainer_invitation', raw, password, 'trainer2')])
  expect(attempts.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(await User.countDocuments({ email: 'invite@example.test' })).toBe(1)
})
test('admin reset revokes sessions immediately and password reset is single-use', async () => {
  const old = sign(student)
  const result = await request(`/admin/users/${student.id}/password-reset`, 'POST', { reason: 'Account recovery requested' })
  expect(result.status).toBe(201)
  const raw = deliveredToken()
  expect((await request('/auth/account', 'GET', undefined, old)).status).toBe(401)
  const newPassword = 'UpdatedSecurePassword42!'
  const attempts = await Promise.all([
    request('/admin/security/reset-password', 'POST', { token: raw, password: newPassword }, null),
    request('/admin/security/reset-password', 'POST', { token: raw, password: 'AnotherSecurePassword42!' }, null)
  ])
  expect(attempts.map(r => r.status).sort()).toEqual([200, 400])
  const user = await User.findById(student.id).select('+password')
  expect(await user!.matchPassword(password)).toBe(false)
  expect(await SecurityAudit.countDocuments({ action: 'password_reset.completed' })).toBe(1)
})
test('resets invalidated by suspension, and audit failure rolls back mutations', async () => {
  await request(`/admin/users/${student.id}/password-reset`, 'POST', { reason: 'Security recovery' })
  const raw = deliveredToken()
  await changeUser(admin.id, student.id, { status: 'suspended' }, 'Suspend user')
  await expect(consumeToken('password_reset', raw, password)).rejects.toMatchObject({ statusCode: 400 })
  const spy = jest.spyOn(SecurityAudit, 'create').mockRejectedValueOnce(new Error('Audit unavailable') as never)
  await expect(changeUser(admin.id, student.id, { status: 'active' }, 'Try recovery')).rejects.toThrow('Audit unavailable')
  spy.mockRestore()
  expect((await User.findById(student.id))!.status).toBe('suspended')
})
test('strict validation, trusted Origin, and legacy endpoints prevent privilege bypasses', async () => {
  expect((await request(`/admin/users/${student.id}/role`, 'PATCH', { role: trainerRole.id, reason: 'Promote user', password })).status).toBe(400)
  expect((await request('/auth/account/update', 'PUT', { role: adminRole.id }, sign(student))).status).toBe(400)
  expect((await request('/auth/register', 'POST', { firstname: 'Test', username: 'test', email: 'test@example.test', password, role: adminRole.id }, null)).status).toBe(400)
  expect((await request(`/auth/user/${student.id}`, 'PUT', { status: 'active' })).status).toBe(400)
  expect((await request(`/auth/role/${studentRole.id}`, 'PUT', { actions: ['manage:any'] })).status).toBe(409)
  expect((await request(`/auth/user/${admin.id}`, 'DELETE')).status).toBe(409)
  const denied = await request(`/admin/users/${student.id}/status`, 'PATCH', { status: 'suspended', reason: 'CSRF attempt' }, null, { cookie: `token=${sign(admin)}`, origin: 'https://evil.test' })
  expect(denied.status).toBe(403)
  expect((await request(`/admin/users/${student.id}/status`, 'PATCH', { status: 'suspended', reason: 'Trusted request' }, null, { cookie: `token=${sign(admin)}`, origin: 'https://client.example.test' })).status).toBe(200)
})
test('registration assigns only student, self-service reset is generic and does not revoke sessions before proof', async () => {
  const registered = await request('/auth/register', 'POST', { firstname: 'New', username: 'newstudent', email: 'new@example.test', password }, null)
  expect(registered.status).toBe(201)
  expect(registered.body.user.password).toBeUndefined()
  expect(registered.body.user.role.name).toBe('student')
  const old = sign(student)
  const known = await request('/auth/forgot-password', 'POST', { email: student.email }, null)
  const raw = deliveredToken()
  const unknown = await request('/auth/forgot-password', 'POST', { email: 'unknown@example.test' }, null)
  expect(known).toEqual(unknown)
  expect((await request('/auth/account', 'GET', undefined, old)).status).toBe(200)
  expect((await request(`/auth/reset-password/${raw}`, 'PUT', { password: 'NewPasswordAfterReset42!' }, null)).status).toBe(200)
  expect((await request('/auth/account', 'GET', undefined, old)).status).toBe(401)
})

test('missing membership lock fails closed without changing the target', async () => {
  await AdminLock.deleteMany({})
  expect((await request(`/admin/users/${student.id}/role`, 'PATCH', { role: trainerRole.id, reason: 'Missing initialization' })).status).toBe(503)
  expect(String((await User.findById(student.id))!.role)).toBe(studentRole.id)
  expect(await SecurityAudit.countDocuments()).toBe(0)
})
test('consumption audit failure rolls back account creation and leaves invitation usable', async () => {
  await invitation()
  const raw = deliveredToken()
  const spy = jest.spyOn(SecurityAudit, 'create').mockRejectedValueOnce(new Error('Audit unavailable') as never)
  await expect(consumeToken('trainer_invitation', raw, password, 'trainer1')).rejects.toThrow('Audit unavailable')
  spy.mockRestore()
  expect(await User.countDocuments({ email: 'invite@example.test' })).toBe(0)
  expect((await AdminToken.findOne())!.state).toBe('sent')
  await expect(consumeToken('trainer_invitation', raw, password, 'trainer1')).resolves.toHaveProperty('id')
})
test('invalid passwords, malformed tokens and public endpoint rate limiting are enforced', async () => {
  expect((await request('/admin/trainer-invitations/accept', 'POST', { token: 'a'.repeat(64), password: '😀'.repeat(20), username: 'trainer1' }, null)).status).toBe(400)
  expect((await request('/admin/security/reset-password', 'POST', { token: 'invalid', password }, null)).status).toBe(400)
  adminLimiter.resetKey('127.0.0.1')
  for (let i = 0; i < 20; i++) expect((await request('/admin/security/reset-password', 'POST', {}, null)).status).toBe(400)
  expect((await request('/admin/security/reset-password', 'POST', {}, null)).status).toBe(429)
})
test('self password change requires current credentials, revokes prior sessions and exposes no secrets', async () => {
  const old = sign(student)
  expect((await request('/auth/update-password', 'PUT', { currentPassword: 'wrong', password }, old)).status).toBe(401)
  const result = await request('/auth/update-password', 'PUT', { currentPassword: password, password: 'NewSelfServicePassword42!' }, old)
  expect(result.status).toBe(200)
  expect(result.body.user.password).toBeUndefined()
  expect((await request('/auth/account', 'GET', undefined, old)).status).toBe(401)
  const user = await User.findById(student.id).select('+password')
  expect(await user!.matchPassword('NewSelfServicePassword42!')).toBe(true)
  const logs = await request(`/admin/audit-logs?actor=${student.id}&target=${student.id}`)
  expect(logs.body.pagination.total).toBe(1)
  expect(logs.body.data[0].action).toBe('user.password_changed')
})
