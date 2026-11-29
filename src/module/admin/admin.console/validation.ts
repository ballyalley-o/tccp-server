import { z } from 'zod'
export const objectId = z.string().regex(/^[a-f\d]{24}$/i)
export const password = z.string().min(12).max(72).refine(value => Buffer.byteLength(value, 'utf8') <= 72, 'Password exceeds bcrypt byte limit')
export const token = z.string().regex(/^[a-f\d]{64}$/)
export const email = z.string().trim().toLowerCase().email().max(254)
export const reason = z.string().trim().min(3).max(500)
export const userFields = '_id firstname lastname email username role organization avatar location status createdAt updatedAt'
export const tokenFields = '_id purpose email firstname lastname user expiresAt state createdBy consumedAt sentAt createdAt updatedAt'
export const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25)
})
