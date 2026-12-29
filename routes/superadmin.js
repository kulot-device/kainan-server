import { Router } from 'express'
import bcrypt from 'bcryptjs'
import mongoose from 'mongoose'
import Tenant, { TENANT_STATUSES, REGISTRATION_STATUSES, TENANT_PLANS, canLogin } from '../models/Tenant.js'
import User from '../models/User.js'
import Branch from '../models/Branch.js'
import Order from '../models/Order.js'
import SuperAdmin from '../models/SuperAdmin.js'
import ActivityLog, { ACTIVITY_EVENTS, logActivity } from '../models/ActivityLog.js'
import Announcement, { ANNOUNCEMENT_TYPES } from '../models/Announcement.js'
import { protectSuper, signImpersonationToken, IMPERSONATION_SECONDS } from '../middleware/auth.js'
import { buildSession, publicSuperAdmin } from './auth.js'
import { parseMessengerId } from '../utils/messenger.js'
import { createTenantWithOwner, trialEnd } from './setup.js'
import { HttpError, badRequest, notFound } from '../utils/http.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'
import { defaultMonthlyFee } from '../utils/billing.js'
import billingRoutes from './superadminBilling.js'
import expansionRoutes, { businessNames } from './superadminExpansions.js'
import pushRoutes from './superadminPush.js'
import usageRoutes from './superadminUsage.js'
import { onlineByTenant } from '../utils/online.js'

/*
|--------------------------------------------------------------------------
| Super Admin (platform)
|--------------------------------------------------------------------------
| Ito lang ang cross-tenant na code. Bilang at metadata lang ng tenant ang
| nakikita rito; para makita ang laman ng tindahan, "Access as" (naka-log,
| 1 oras, at may tatak na [SA] sa Audit ng tindahan).
*/
const router = Router()
router.use(protectSuper)

const DAY = 86400000
const ROLE_ORDER = ['Owner', 'Manager', 'Cashier', 'Kitchen']
const id = (v, what = 'ID') => {
  if (!mongoose.isValidObjectId(v)) throw badRequest(`Invalid na ${what}.`)
  return new mongoose.Types.ObjectId(String(v))
}
const str = (v, max) => String(v ?? '').trim().slice(0, max)
const ymd = (v, field) => {
  if (v === null || v === '') return null
  if (!isValidDateKey(String(v))) throw badRequest(`Invalid na petsa (${field}).`)
  return String(v)
}
const saLog = (req, data) => logActivity(req, { actor: req.superAdmin.username, username: req.superAdmin.username, ...data })

// Lampas na ang trial o subscription (paalala lang)
const overdue = (t, today) =>
  (t.status === 'Trial' && t.trialEndsAt && t.trialEndsAt < today) ||
  (t.status === 'Active' && t.subscriptionEndsAt && t.subscriptionEndsAt < today)

router.get('/me', (req, res) => res.json({ superAdmin: publicSuperAdmin(req.superAdmin) }))

router.use('/billing', billingRoutes)
router.use('/expansions', expansionRoutes)
router.use('/push', pushRoutes)
router.use('/usage', usageRoutes)

// GET /online → { [tenantId]: [{ username, role, lastSeen }] }
router.get('/online', (req, res) => res.json(onlineByTenant()))

// ===== Tenants =====

// GET /tenants?q=&status= → { counts, rows }
router.get('/tenants', async (req, res) => {
  const filter = {}
  if (TENANT_STATUSES.includes(req.query.status)) filter.status = req.query.status
  const q = str(req.query.q, 60)
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
    filter.$or = [{ name: rx }, { slug: rx }, { contactNumber: rx }, { messengerId: rx }, { email: rx }]
  }
  const tenants = await Tenant.find(filter).sort({ createdAt: -1 }).limit(500).lean()
  const ids = tenants.map(t => t._id)
  const since30 = new Date(Date.now() - 30 * DAY)
  const since24 = new Date(Date.now() - DAY)

  const [users, branches, sales, statusCounts, logins24] = await Promise.all([
    User.aggregate([
      { $match: { tenant: { $in: ids } } },
      { $sort: { createdAt: 1 } },
      {
        $group: {
          _id: '$tenant',
          n: { $sum: { $cond: ['$isActive', 1, 0] } },
          lastLoginAt: { $max: '$lastLoginAt' },
          owners: { $push: { $cond: [{ $and: [{ $eq: ['$role', 'Owner'] }, '$isActive'] }, { _id: '$_id', name: '$name', username: '$username', role: '$role' }, '$$REMOVE'] } },
          cashiers: { $push: { $cond: [{ $and: [{ $eq: ['$role', 'Cashier'] }, '$isActive'] }, { _id: '$_id', username: '$username', role: '$role' }, '$$REMOVE'] } }
        }
      }
    ]),
    Branch.aggregate([
      { $match: { tenant: { $in: ids }, isActive: true } },
      { $group: { _id: '$tenant', n: { $sum: 1 }, businesses: { $addToSet: { $ifNull: ['$business', 'main'] } } } }
    ]),
    Order.aggregate([
      { $match: { tenant: { $in: ids }, createdAt: { $gte: since30 }, status: { $ne: 'Void' } } },
      {
        $group: {
          _id: '$tenant',
          orders: { $sum: 1 },
          sales: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$total', 0] } },
          lastOrderAt: { $max: '$createdAt' }
        }
      }
    ]),
    Tenant.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    ActivityLog.distinct('tenant', { event: 'LOGIN', at: { $gte: since24 } })
  ])

  const m = rows => new Map(rows.map(r => [String(r._id), r]))
  const U = m(users); const B = m(branches); const S = m(sales)
  const today = toBusinessDate()
  const defaultFee = await defaultMonthlyFee()
  const rows = tenants.map(t => {
    const k = String(t._id)
    return {
      _id: t._id,
      name: t.name,
      slug: t.slug,
      businessType: t.businessType,
      status: t.status || 'Active',
      plan: t.plan || 'Basic',
      trialEndsAt: t.trialEndsAt || null,
      subscriptionEndsAt: t.subscriptionEndsAt || null,
      monthlyFee: t.monthlyFee || 0,
      planFee: t.monthlyFee || defaultFee, // ang talagang sinisingil
      extraFee: t.extraFee || 0,
      limits: t.limits || { branches: 0, users: 0 },
      contactNumber: t.contactNumber || '',
      messengerId: t.messengerId || '',
      email: t.email || '',
      notes: t.notes || '',
      rejectReason: t.rejectReason || '',
      forcedMessage: t.forcedMessage || '',
      themeColor: t.themeColor,
      createdAt: t.createdAt,
      owner: U.get(k)?.owners?.[0] || null,
      cashier: U.get(k)?.cashiers?.[0] || null,
      users: U.get(k)?.n || 0,
      branches: B.get(k)?.n || 0,
      businesses: B.get(k)?.businesses.length || 0,
      orders30: S.get(k)?.orders || 0,
      sales30: Math.round((S.get(k)?.sales || 0) * 100) / 100,
      lastOrderAt: S.get(k)?.lastOrderAt || null,
      lastLoginAt: U.get(k)?.lastLoginAt || null,
      overdue: overdue(t, today)
    }
  })

  const counts = Object.fromEntries(TENANT_STATUSES.map(s => [s, 0]))
  // Ang mga lumang tenant na walang status ay "Active"
  for (const c of statusCounts) counts[c._id || 'Active'] = (counts[c._id || 'Active'] || 0) + c.n
  res.json({
    today,
    counts: { ...counts, total: Object.values(counts).reduce((a, b) => a + b, 0), overdue: rows.filter(r => r.overdue).length, active24h: logins24.length },
    rows
  })
})

// ===== Bagong registration: approve / reject =====

router.get('/registrations/pending-count', async (req, res) => {
  res.json({ n: await Tenant.countDocuments({ status: 'Pending' }) })
})

// Sabay ang pag-check at pagpalit ng status, para hindi madoble ang desisyon
async function decide (req, from, set) {
  const t = await Tenant.findOneAndUpdate({ _id: id(req.params.id), status: { $in: from } }, { $set: set }, { returnDocument: 'after' }).lean()
  if (!t) throw badRequest('Hindi na naghihintay ng approval ang registration na ito. I-refresh ang page.')
  return t
}

// Dito nagsisimula ang libreng trial, hindi sa araw ng pagrehistro. Pwede ring baguhin ang isip sa na-reject na.
router.post('/tenants/:id/approve', async (req, res) => {
  const t = await decide(req, REGISTRATION_STATUSES, { status: 'Trial', trialEndsAt: trialEnd(), rejectReason: '' })
  await saLog(req, { event: 'REGISTRATION_APPROVED', tenant: t._id, detail: `${t.slug} · trial hanggang ${t.trialEndsAt}` })
  res.json({ status: t.status, trialEndsAt: t.trialEndsAt })
})

router.post('/tenants/:id/reject', async (req, res) => {
  const reason = str(req.body?.reason, 300)
  if (!reason) throw badRequest('Ilagay ang dahilan. Makikita ito ng nagrehistro sa login page.')
  const t = await decide(req, ['Pending'], { status: 'Rejected', rejectReason: reason })
  await saLog(req, { event: 'REGISTRATION_REJECTED', tenant: t._id, detail: `${t.slug} · ${reason}` })
  res.json({ status: t.status })
})

// GET /tenants/:id → detalye, branches, users, mga login
router.get('/tenants/:id', async (req, res) => {
  const tid = id(req.params.id)
  const tenant = await Tenant.findById(tid).lean()
  if (!tenant) throw notFound('Hindi nahanap ang tenant.')
  const since30 = new Date(Date.now() - 30 * DAY)
  const [branches, users, stats, allOrders, logins, names] = await Promise.all([
    Branch.find({ tenant: tid }).select('name code isActive tableCount address business extraFee').sort({ createdAt: 1 }).lean(),
    User.find({ tenant: tid }).select('name username role isActive lastLoginAt allBranches').sort({ role: 1, username: 1 }).lean(),
    Order.aggregate([
      { $match: { tenant: tid, createdAt: { $gte: since30 }, status: { $ne: 'Void' } } },
      { $group: { _id: null, orders: { $sum: 1 }, sales: { $sum: { $cond: [{ $eq: ['$paymentStatus', 'Paid'] }, '$total', 0] } } } }
    ]),
    Order.countDocuments({ tenant: tid }),
    ActivityLog.find({ tenant: tid }).sort({ at: -1 }).limit(60).lean(),
    businessNames(tid)
  ])
  res.json({
    defaultMonthlyFee: await defaultMonthlyFee(),
    tenant: { ...tenant, status: tenant.status || 'Active', plan: tenant.plan || 'Basic' },
    branches: branches.map(b => ({ ...b, businessName: b.business ? names.get(String(b.business)) || '' : tenant.name })),
    users: users.sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role)),
    stats: { orders30: stats[0]?.orders || 0, sales30: Math.round((stats[0]?.sales || 0) * 100) / 100, ordersAll: allOrders },
    logins
  })
})

// POST /tenants → bagong tindahan + Owner (gaya ng Setup)
router.post('/tenants', async (req, res) => {
  const b = req.body || {}
  const status = ['Trial', 'Active'].includes(b.status) ? b.status : 'Trial'
  const plan = TENANT_PLANS.includes(b.plan) ? b.plan : (status === 'Trial' ? 'Trial' : 'Basic')
  const { tenant, owner } = await createTenantWithOwner(b, { status, plan })
  await saLog(req, { event: 'TENANT_CREATED', tenant: tenant._id, detail: `${tenant.slug} · ${status} · owner ${owner.username}` })
  res.status(201).json({ _id: tenant._id, slug: tenant.slug, owner: owner.username })
})

// PATCH /tenants/:id → status, plan, petsa, fee, limits, contact, notes
router.patch('/tenants/:id', async (req, res) => {
  const t = await Tenant.findById(id(req.params.id))
  if (!t) throw notFound('Hindi nahanap ang tenant.')
  const b = req.body || {}
  const changed = []
  const set = (field, value) => {
    if (String(t[field] ?? '') !== String(value ?? '')) changed.push(`${field}: ${t[field] ?? '—'} → ${value ?? '—'}`)
    t[field] = value
  }

  if (b.status !== undefined) {
    if (!TENANT_STATUSES.includes(b.status)) throw badRequest('Invalid na status.')
    if (b.status !== t.status && [b.status, t.status].some(s => REGISTRATION_STATUSES.includes(s))) throw badRequest('Gamitin ang Approve o Reject para sa bagong registration.')
    set('status', b.status)
  }
  if (b.plan !== undefined) {
    if (!TENANT_PLANS.includes(b.plan)) throw badRequest('Invalid na plan.')
    set('plan', b.plan)
  }
  if (b.trialEndsAt !== undefined) set('trialEndsAt', ymd(b.trialEndsAt, 'trial'))
  if (b.subscriptionEndsAt !== undefined) set('subscriptionEndsAt', ymd(b.subscriptionEndsAt, 'subscription'))
  if (b.monthlyFee !== undefined) {
    const n = Number(b.monthlyFee)
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw badRequest('Invalid na monthly fee.')
    set('monthlyFee', Math.round(n * 100) / 100)
  }
  if (b.limits && typeof b.limits === 'object') {
    for (const k of ['branches', 'users']) {
      if (b.limits[k] === undefined) continue
      const n = Number(b.limits[k])
      if (!Number.isInteger(n) || n < 0 || n > 10000) throw badRequest(`Invalid na limit (${k}).`)
      if (t.limits[k] !== n) changed.push(`limit ${k}: ${t.limits[k] || '∞'} → ${n || '∞'}`)
      t.limits[k] = n
    }
  }
  if (b.contactNumber !== undefined) set('contactNumber', str(b.contactNumber, 40))
  if (b.messengerId !== undefined) set('messengerId', parseMessengerId(b.messengerId))
  if (b.email !== undefined) set('email', str(b.email, 120))
  if (b.notes !== undefined) {
    const notes = str(b.notes, 1000)
    if (notes !== t.notes) changed.push('notes')
    t.notes = notes
  }

  await t.save()
  if (changed.length) await saLog(req, { event: 'TENANT_UPDATED', tenant: t._id, detail: changed.join('; ').slice(0, 500) })
  res.json({ ok: true, changed })
})

// POST /tenants/:id/forced-message { message } — blangko = tanggalin
router.post('/tenants/:id/forced-message', async (req, res) => {
  const message = str(req.body?.message, 1000)
  const t = await Tenant.findByIdAndUpdate(
    id(req.params.id),
    { $set: { forcedMessage: message, forcedAt: message ? new Date() : null } },
    { returnDocument: 'after' }
  ).lean()
  if (!t) throw notFound('Hindi nahanap ang tenant.')
  await saLog(req, { event: 'FORCED_MESSAGE', tenant: t._id, detail: message ? message.slice(0, 200) : '(tinanggal)' })
  res.json({ forcedMessage: t.forcedMessage, forcedAt: t.forcedAt })
})

// POST /tenants/:id/reset-password { userId, password }
router.post('/tenants/:id/reset-password', async (req, res) => {
  const tid = id(req.params.id)
  const password = String(req.body?.password || '')
  if (password.length < 6) throw badRequest('Ang password ay dapat 6 characters pataas.')
  const user = await User.findOne({ _id: id(req.body?.userId, 'user'), tenant: tid })
  if (!user) throw notFound('Hindi nahanap ang user.')
  user.passwordHash = await bcrypt.hash(password, 10)
  await user.save()
  await saLog(req, { event: 'PASSWORD_RESET', tenant: tid, user: user._id, detail: `${user.username} (${user.role})` })
  res.json({ ok: true, username: user.username })
})

// POST /tenants/:id/impersonate { userId } — "Access as" (1 oras, naka-log)
router.post('/tenants/:id/impersonate', async (req, res) => {
  const tid = id(req.params.id)
  const tenant = await Tenant.findById(tid)
  if (!tenant || tenant.isActive === false) throw notFound('Hindi nahanap ang tenant.')
  const user = await User.findOne({ _id: id(req.body?.userId, 'user'), tenant: tid })
  if (!user || !user.isActive) throw notFound('Hindi nahanap ang user (o naka-deactivate).')

  const token = signImpersonationToken(user, req.superAdmin)
  const expiresAt = new Date(Date.now() + IMPERSONATION_SECONDS * 1000)
  await saLog(req, {
    event: 'IMPERSONATE',
    tenant: tid,
    user: user._id,
    detail: `${req.superAdmin.username} → ${user.username} (${user.role})${canLogin(tenant) ? '' : ' · naka-' + tenant.status}`
  })
  res.json({ ...(await buildSession(user, tenant)), token, impersonation: { by: req.superAdmin.username, expiresAt } })
})

// ===== Announcements =====

function parseAnnouncement (b) {
  const out = {}
  if (b.type !== undefined) {
    if (!ANNOUNCEMENT_TYPES.includes(b.type)) throw badRequest('Invalid na uri.')
    out.type = b.type
  }
  if (b.title !== undefined) out.title = str(b.title, 120)
  if (b.body !== undefined) out.body = str(b.body, 2000)
  if (typeof b.active === 'boolean') out.active = b.active
  if (typeof b.showOnLogin === 'boolean') out.showOnLogin = b.showOnLogin
  if (b.tenant !== undefined) out.tenant = b.tenant ? id(b.tenant, 'tenant') : null
  for (const f of ['startsAt', 'endsAt']) {
    if (b[f] === undefined) continue
    if (!b[f]) { out[f] = null; continue }
    const d = new Date(b[f])
    if (Number.isNaN(d.getTime())) throw badRequest(`Invalid na petsa (${f}).`)
    out[f] = d
  }
  if (out.startsAt && out.endsAt && out.endsAt <= out.startsAt) throw badRequest('Dapat mas huli ang katapusan kaysa simula.')
  return out
}

router.get('/announcements', async (req, res) => {
  res.json(await Announcement.find({}).sort({ createdAt: -1 }).limit(200).populate('tenant', 'name slug').lean())
})

router.post('/announcements', async (req, res) => {
  const data = parseAnnouncement(req.body || {})
  if (!data.title || data.title.length < 3) throw badRequest('Ilagay ang title (hindi bababa sa 3 letra).')
  const a = await Announcement.create({ ...data, createdBy: req.superAdmin.username })
  await saLog(req, { event: 'ANNOUNCEMENT', tenant: a.tenant, detail: `bago: ${a.title}` })
  res.status(201).json(a)
})

router.patch('/announcements/:id', async (req, res) => {
  const a = await Announcement.findByIdAndUpdate(id(req.params.id), { $set: parseAnnouncement(req.body || {}) }, { returnDocument: 'after', runValidators: true })
  if (!a) throw notFound()
  res.json(a)
})

router.delete('/announcements/:id', async (req, res) => {
  const a = await Announcement.findByIdAndDelete(id(req.params.id))
  if (!a) throw notFound()
  await saLog(req, { event: 'ANNOUNCEMENT', tenant: a.tenant, detail: `binura: ${a.title}` })
  res.json({ ok: true })
})

// ===== Activity at security =====

const withTenantNames = async rows => {
  const ids = [...new Set(rows.map(r => String(r.tenant || '')).filter(Boolean))]
  const names = new Map((await Tenant.find({ _id: { $in: ids } }).select('name slug').lean()).map(t => [String(t._id), t]))
  return rows.map(r => ({
    _id: r._id,
    at: r.at,
    event: r.event,
    username: r.username,
    actor: r.actor,
    detail: r.detail,
    ip: r.ip,
    userAgent: r.userAgent,
    tenantId: r.tenant || null,
    tenant: r.tenant ? names.get(String(r.tenant))?.name || '?' : null
  }))
}

// GET /activity?date=YYYY-MM-DD&tenant=&event=
router.get('/activity', async (req, res) => {
  const date = isValidDateKey(String(req.query.date || '')) ? String(req.query.date) : toBusinessDate()
  const start = new Date(`${date}T00:00:00+08:00`)
  const filter = { at: { $gte: start, $lt: new Date(start.getTime() + DAY) } }
  if (req.query.tenant) filter.tenant = id(req.query.tenant, 'tenant')
  if (ACTIVITY_EVENTS.includes(req.query.event)) filter.event = req.query.event
  const rows = await ActivityLog.find(filter).sort({ at: -1 }).limit(1000).lean()
  res.json({ date, events: ACTIVITY_EVENTS, rows: await withTenantNames(rows) })
})

// GET /security → sunod-sunod na maling login, mga nag-login ngayon, huling ginawa ng SA
router.get('/security', async (req, res) => {
  const now = Date.now()
  const dayStart = new Date(`${toBusinessDate()}T00:00:00+08:00`)
  const [bursts, today, saActions] = await Promise.all([
    ActivityLog.aggregate([
      { $match: { event: { $in: ['FAILED_LOGIN', 'SA_FAILED_LOGIN'] }, at: { $gte: new Date(now - 60 * 60 * 1000) } } },
      { $group: { _id: { tenant: '$tenant', username: '$username', ip: '$ip' }, attempts: { $sum: 1 }, last: { $max: '$at' } } },
      { $match: { attempts: { $gte: 3 } } },
      { $sort: { attempts: -1 } },
      { $limit: 50 }
    ]),
    ActivityLog.aggregate([
      { $match: { event: 'LOGIN', at: { $gte: dayStart } } },
      { $group: { _id: { tenant: '$tenant', username: '$username' }, sessions: { $sum: 1 }, last: { $max: '$at' }, ips: { $addToSet: '$ip' } } },
      { $sort: { last: -1 } },
      { $limit: 200 }
    ]),
    ActivityLog.find({ actor: { $ne: '' }, event: { $nin: ['SA_LOGIN'] } }).sort({ at: -1 }).limit(30).lean()
  ])
  const named = await withTenantNames([
    ...bursts.map(b => ({ tenant: b._id.tenant })),
    ...today.map(t => ({ tenant: t._id.tenant }))
  ])
  const nameOf = i => named[i]?.tenant || null
  res.json({
    failedBursts: bursts.map((b, i) => ({ tenant: nameOf(i) || '— (Super Admin / hindi kilala)', username: b._id.username, ip: b._id.ip, attempts: b.attempts, last: b.last })),
    loginsToday: today.map((t, i) => ({ tenant: nameOf(bursts.length + i), username: t._id.username, sessions: t.sessions, devices: t.ips.length, last: t.last })),
    superAdminActions: await withTenantNames(saActions)
  })
})

// ===== Sariling account =====
router.post('/change-password', async (req, res) => {
  const { currentPassword, newPassword } = req.body || {}
  if (String(newPassword || '').length < 12) throw badRequest('Ang password ng Super Admin ay dapat 12 characters pataas.')
  const sa = await SuperAdmin.findById(req.superAdmin._id).select('+passwordHash')
  if (!(await bcrypt.compare(String(currentPassword || ''), sa.passwordHash))) throw new HttpError(400, 'Mali ang kasalukuyang password.')
  sa.passwordHash = await bcrypt.hash(newPassword, 10)
  await sa.save()
  res.json({ message: 'Napalitan na ang password.' })
})

export default router
