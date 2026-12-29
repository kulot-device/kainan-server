import { Router } from 'express'
import bcrypt from 'bcryptjs'
import Tenant, { canLogin } from '../models/Tenant.js'
import SuperAdmin from '../models/SuperAdmin.js'
import { logActivity } from '../models/ActivityLog.js'
import { alertLogin } from '../utils/push.js'
import User from '../models/User.js'
import Branch from '../models/Branch.js'
import { protect, signToken, signSuperToken, SUSPENDED_MESSAGE } from '../middleware/auth.js'
import { HttpError, badRequest } from '../utils/http.js'

const router = Router()

export function publicUser (u) {
  return {
    _id: u._id,
    name: u.name,
    username: u.username,
    role: u.role,
    allBranches: u.role === 'Owner' || u.allBranches,
    branches: u.branches,
    onboarding: { done: !!u.onboarding?.doneAt, steps: u.onboarding?.steps || [] }
  }
}

export function publicTenant (t) {
  return {
    _id: t._id,
    name: t.name,
    slug: t.slug,
    businessType: t.businessType,
    tagline: t.tagline,
    themeColor: t.themeColor,
    settings: t.settings
  }
}

// Session payload: user, tenant at mga branch na accessible
export async function buildSession (user, tenant) {
  const filter = { tenant: tenant._id, isActive: true }
  if (!(user.role === 'Owner' || user.allBranches)) filter._id = { $in: user.branches }
  const branches = await Branch.find(filter).sort({ createdAt: 1 }).lean()
  return { user: publicUser(user), tenant: publicTenant(tenant), branches }
}

export const publicSuperAdmin = sa => ({ _id: sa._id, name: sa.name, username: sa.username, role: 'SuperAdmin' })

// Blangkong store code = Super Admin ng platform
async function superLogin (req, res, username, password) {
  const sa = await SuperAdmin.findOne({ username }).select('+passwordHash')
  if (!sa || !sa.isActive || !(await bcrypt.compare(password, sa.passwordHash))) {
    await logActivity(req, { event: 'SA_FAILED_LOGIN', username })
    throw new HttpError(401, 'Mali ang username o password.')
  }
  sa.lastLoginAt = new Date()
  await sa.save()
  await logActivity(req, { event: 'SA_LOGIN', user: sa._id, username, actor: username })
  res.json({ superAdmin: publicSuperAdmin(sa), token: signSuperToken(sa) })
}

router.post('/login', async (req, res) => {
  const slug = String(req.body?.store || '').trim().toLowerCase()
  const username = String(req.body?.username || '').trim().toLowerCase()
  const password = String(req.body?.password || '')
  if (!username || !password) throw badRequest('Kumpletuhin ang store code, username at password.')
  if (!slug) return superLogin(req, res, username, password)

  const fail = new HttpError(401, 'Mali ang store code, username o password.')

  const tenant = await Tenant.findOne({ slug })
  if (!tenant || !tenant.isActive) {
    await logActivity(req, { event: 'FAILED_LOGIN', username, detail: `store: ${slug.slice(0, 40)}` })
    throw fail
  }

  const user = await User.findOne({ tenant: tenant._id, username }).select('+passwordHash')
  const ok = !!user && user.isActive && await bcrypt.compare(password, user.passwordHash)
  if (!ok) {
    await logActivity(req, { event: 'FAILED_LOGIN', tenant: tenant._id, user: user?._id ?? null, username })
    throw fail
  }

  if (!canLogin(tenant)) {
    await logActivity(req, { event: 'BLOCKED_LOGIN', tenant: tenant._id, user: user._id, username, detail: tenant.status })
    throw new HttpError(403, SUSPENDED_MESSAGE)
  }

  user.lastLoginAt = new Date()
  await user.save()
  await logActivity(req, { event: 'LOGIN', tenant: tenant._id, user: user._id, username, detail: user.role })
  alertLogin(tenant, user)

  res.json({ ...(await buildSession(user, tenant)), token: signToken(user) })
})

router.get('/me', protect, async (req, res) => {
  res.json(await buildSession(req.user, req.tenant))
})

router.post('/change-password', protect, async (req, res) => {
  if (req.impersonatedBy) throw new HttpError(403, 'Hindi pwedeng palitan ang password habang naka-Access as.')
  const { currentPassword, newPassword } = req.body || {}
  if (String(newPassword || '').length < 6) throw badRequest('Ang bagong password ay dapat 6 characters pataas.')
  const user = await User.findById(req.user._id).select('+passwordHash')
  if (!(await bcrypt.compare(String(currentPassword || ''), user.passwordHash))) {
    throw badRequest('Mali ang kasalukuyang password.')
  }
  user.passwordHash = await bcrypt.hash(newPassword, 10)
  await user.save()
  res.json({ message: 'Napalitan na ang password.' })
})

export default router
