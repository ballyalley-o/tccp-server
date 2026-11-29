import crypto from 'node:crypto'
import mongoose, { type ClientSession } from 'mongoose'
import AuthUser from '@module/auth/auth.user/model/AuthUser'
import AuthRole from '@module/auth/auth.role/model/AuthRole'
import ErrorResponse from '@common/util/error-response'
import { AdminLock, AdminToken, SecurityAudit } from './models'

export const fail = (message: string, status = 400): never => { throw new ErrorResponse(message, status) }
export const hashToken = (value: string) => crypto.createHash('sha256').update(value).digest('hex')
export const makeToken = () => crypto.randomBytes(32).toString('hex')
export const audit = async (session: ClientSession, actor: string | undefined, action: string, target: string, details = {}) => {
  await SecurityAudit.create([{ actor, action, target, details }], { session })
}
export const transaction = async <T>(work: (session: ClientSession) => Promise<T>): Promise<T> => {
  let result!: T
  await mongoose.connection.transaction(async session => { result = await work(session) })
  return result
}
const lock = async (session: ClientSession) => {
  // Fail closed when deployment has not initialized the lock.
  const result = await AdminLock.updateOne({ _id: 'membership' }, { $inc: { revision: 1 } }, { session })
  if (!result.matchedCount) fail('Admin security initialization is required', 503)
}
const authorizeActor = async (actor: string, session: ClientSession) => {
  const user = await AuthUser.findOne({ _id: actor, status: 'active', archivedAt: null, deletedAt: null }).session(session)
  if (!user || !await AuthRole.exists({ _id: user.role, actions: 'manage:any', archivedAt: null }).session(session)) fail('Administrator access required', 403)
}
export const changeUser = async (actor: string, id: string, change: { role?: string; status?: 'active' | 'suspended'; revoke?: boolean }, reason: string) => {
  return transaction(async session => {
    await lock(session)
    await authorizeActor(actor, session)
    const user = await AuthUser.findById(id).session(session)
    if (!user) return fail('User not found', 404)
    if (id === actor && (change.role || change.status === 'suspended')) fail('Administrators cannot change their own role or suspend themselves', 409)
    if (!['active', 'suspended'].includes(user.status) || user.archivedAt || user.deletedAt) fail('Archived or deleted accounts require a separate recovery workflow', 409)
    const roles = await AuthRole.find({ actions: 'manage:any', archivedAt: null }).session(session)
    const adminIds = roles.map(role => role._id)
    if (change.role) {
      const role = await AuthRole.findOne({ _id: change.role, archivedAt: null }).session(session)
      if (!role) return fail('Role not found', 404)
      if (role.name === 'admin' && !user.organization) fail('An organization is required for an administrator')
    }
    const losesAdmin = (change.status === 'suspended') || (change.role && !adminIds.some(id => String(id) === change.role))
    if (user.status === 'active' && adminIds.some(id => String(id) === String(user.role)) && losesAdmin) {
      const count = await AuthUser.countDocuments({ role: { $in: adminIds }, status: 'active', archivedAt: null, deletedAt: null }).session(session)
      if (count <= 1) fail('Cannot remove the last active administrator', 409)
    }
    const before = { role: String(user.role), status: user.status }
    if (change.role) user.role = new mongoose.Types.ObjectId(change.role)
    if (change.status) user.status = change.status
    user.tokenVersion = (user.tokenVersion || 0) + 1
    user.updatedBy = new mongoose.Types.ObjectId(actor)
    user.resetPasswordToken = ''
    user.resetPasswordExpire = new Date(0)
    await user.save({ session })
    await AdminToken.updateMany({ user: id, purpose: 'password_reset', state: { $in: ['pending', 'sent', 'failed'] } }, { state: 'revoked' }, { session })
    await audit(session, actor, change.role ? 'user.role_changed' : change.status ? 'user.status_changed' : 'user.sessions_revoked', id, {
      reason, before, after: { role: String(user.role), status: user.status }
    })
    return AuthUser.findById(id).select('_id firstname lastname email username organization role status').session(session).lean()
  })
}

export const issueToken = async (actor: string | undefined, purpose: 'trainer_invitation' | 'password_reset', data: { email: string; firstname?: string; lastname?: string; user?: string }, raw: string, reason: string, expectedHash?: string) => {
  return transaction(async session => {
    if (actor) { await lock(session); await authorizeActor(actor, session) }
    let userVersion: number | undefined
    if (purpose === 'trainer_invitation') {
      if (await AuthUser.exists({ email: { $regex: `^${data.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } }).session(session)) fail('An account with this email already exists; assign its role through user management', 409)
      if (!await AuthRole.exists({ name: 'trainer', archivedAt: null }).session(session)) fail('Trainer role is not configured', 409)
    } else {
      const user = await AuthUser.findOneAndUpdate({ _id: data.user, status: 'active', archivedAt: null, deletedAt: null }, { ...(actor ? { $inc: { tokenVersion: 1 } } : {}), $unset: { resetPasswordToken: '', resetPasswordExpire: '' } }, { session, new: true })
      if (!user) return fail('Active user not found', 404)
      data.email = user.email
      userVersion = user.tokenVersion
    }
    const record = await AdminToken.findOneAndUpdate({ purpose, email: data.email, ...(expectedHash ? { tokenHash: expectedHash, state: { $in: ['pending', 'sent', 'failed'] } } : {}) }, {
      $set: { ...data, purpose, tokenHash: hashToken(raw), expiresAt: new Date(Date.now() + (purpose === 'trainer_invitation' ? 48 : 1) * 3600000), state: 'pending', createdBy: actor, userVersion },
      $unset: { consumedAt: '', sentAt: '' }
    }, { upsert: !expectedHash, new: true, runValidators: true, session })
    if (!record) return fail('Invitation changed; reload and retry', 409)
    await audit(session, actor, `${purpose}.issued`, String(record._id), { email: data.email, reason })
    return record.toObject()
  })
}
export const deliveryResult = async (id: string, raw: string, sent: boolean, actor: string | undefined) => transaction(async session => {
  const result = await AdminToken.updateOne({ _id: id, tokenHash: hashToken(raw), state: 'pending' }, { $set: { state: sent ? 'sent' : 'failed', ...(sent ? { sentAt: new Date() } : {}) } }, { session })
  if (result.modifiedCount) await audit(session, actor, sent ? 'security_email.sent' : 'security_email.failed', id)
})
export const revokeInvitation = async (actor: string, id: string, reason: string) => transaction(async session => {
  await lock(session)
  await authorizeActor(actor, session)
  const record = await AdminToken.findOneAndUpdate({ _id: id, purpose: 'trainer_invitation', state: { $in: ['pending', 'sent', 'failed'] } }, { state: 'revoked' }, { session, new: true })
  if (!record) return fail('Pending invitation not found', 404)
  await audit(session, actor, 'trainer_invitation.revoked', id, { reason })
})
export const consumeToken = async (purpose: 'trainer_invitation' | 'password_reset', raw: string, password: string, username?: string) => transaction(async session => {
  const record = await AdminToken.findOneAndUpdate({ purpose, tokenHash: hashToken(raw), state: 'sent', expiresAt: { $gt: new Date() } }, { state: 'accepted', consumedAt: new Date() }, { session, new: true })
  if (!record) return fail('Invalid or expired token')
  let user
  if (purpose === 'trainer_invitation') {
    const role = await AuthRole.findOne({ name: 'trainer', archivedAt: null }).session(session)
    if (!role) return fail('Trainer role is not configured', 409)
    if (await AuthUser.exists({ email: { $regex: `^${record.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } }).session(session)) fail('An account with this email already exists', 409)
    ;[user] = await AuthUser.create([{ firstname: record.firstname, lastname: record.lastname, email: record.email, username, password, role: role._id, status: 'active', createdBy: record.createdBy }], { session })
  } else {
    user = await AuthUser.findOne({ _id: record.user, tokenVersion: record.userVersion, status: 'active', archivedAt: null, deletedAt: null }).session(session)
    if (!user) return fail('Invalid or expired token')
    user.password = password
    user.tokenVersion += 1
    user.resetPasswordToken = ''
    user.resetPasswordExpire = new Date(0)
    await user.save({ session })
  }
  await audit(session, String(user._id), `${purpose}.completed`, String(record._id))
  return { id: String(user._id) }
})
