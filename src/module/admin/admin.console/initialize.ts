import mongoose from 'mongoose'
import GLOBAL from '@config/global.config'
import AuthRole from '@module/auth/auth.role/model/AuthRole'
import AuthUser from '@module/auth/auth.user/model/AuthUser'
import { AdminLock, AdminToken, SecurityAudit } from './models'

// Explicit deployment command; importing the HTTP application never migrates data.
if (!GLOBAL.DB_URI) throw new Error('DB_URI is required')
try {
  await mongoose.connect(GLOBAL.DB_URI)
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 })
  if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('Admin security requires a MongoDB replica set or sharded cluster')
  await AuthUser.updateMany({ tokenVersion: { $exists: false } }, { $set: { tokenVersion: 0 } })
  await AuthUser.createIndexes()
  await AuthRole.createIndexes()
  await AdminToken.createIndexes()
  await SecurityAudit.createIndexes()
  await AdminLock.updateOne({ _id: 'membership' }, { $setOnInsert: { revision: 0 } }, { upsert: true })
  console.log('Admin security indexes and membership lock initialized')
} finally { await mongoose.disconnect() }
