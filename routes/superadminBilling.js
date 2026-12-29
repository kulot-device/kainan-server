import { Router } from 'express'
import mongoose from 'mongoose'
import Tenant from '../models/Tenant.js'
import BillingPayment, { BILLING_METHODS, PAYMENT_STATUSES } from '../models/BillingPayment.js'
import { getSetting, setSetting } from '../models/PlatformSetting.js'
import { logActivity } from '../models/ActivityLog.js'
import { badRequest, notFound } from '../utils/http.js'
import { toBusinessDate, isValidDateKey, addDays } from '../utils/dates.js'
import { dueInfo, extendedEnd, defaultFeeOf, defaultMonthlyFee } from '../utils/billing.js'
import { normalizeMessengerId, isMessengerLinkable, messengerPageOf } from '../utils/messenger.js'
import { publicPayTo } from './billing.js'

/*
|--------------------------------------------------------------------------
| Billing ng platform (Super Admin) — naka-mount sa /api/superadmin/billing
|--------------------------------------------------------------------------
| Pag-verify/reject ng mga bayad ng tindahan, direktang pagtala ng bayad,
| listahan ng dapat singilin, at kung saan magbabayad (GCash/Maya/bangko/QR).
*/
const router = Router()

const oid = (v, what = 'ID') => {
  if (!mongoose.isValidObjectId(v)) throw badRequest(`Invalid na ${what}.`)
  return new mongoose.Types.ObjectId(String(v))
}
const saLog = (req, data) => logActivity(req, { actor: req.superAdmin.username, username: req.superAdmin.username, ...data })
const monthsOf = v => {
  const n = Math.trunc(Number(v) || 0)
  if (n < 1 || n > 24) throw badRequest('1 hanggang 24 na buwan lang.')
  return n
}
const amountOf = v => {
  const n = Math.round(Number(v) * 100) / 100
  if (!(n >= 0) || n > 1_000_000) throw badRequest('Invalid na halaga.')
  return n
}

// I-extend ang subscription ng tindahan; ibinabalik ang [dati, bago]
async function applyPayment (tenantId, months) {
  const t = await Tenant.findById(tenantId)
  if (!t) throw notFound('Wala na ang tindahang ito.')
  const before = t.subscriptionEndsAt || null
  const after = extendedEnd(t, months)
  t.subscriptionEndsAt = after
  if (['Trial', 'Suspended'].includes(t.status || 'Active')) t.status = 'Active'
  if (!t.plan || t.plan === 'Trial') t.plan = 'Basic'
  await t.save()
  return { tenant: t, before, after }
}

// GET /billing?status=&tenant= → { counts, summary, dueSoon, rows }
router.get('/', async (req, res) => {
  const filter = {}
  if (PAYMENT_STATUSES.includes(req.query.status)) filter.status = req.query.status
  if (req.query.tenant) filter.tenant = oid(req.query.tenant, 'tenant')

  const today = toBusinessDate()
  const monthStart = `${today.slice(0, 7)}-01`
  const [defaultFee, rows, counts, monthAgg, tenants] = await Promise.all([
    defaultMonthlyFee(),
    BillingPayment.find(filter).sort({ createdAt: -1 }).limit(300).populate('tenant', 'name slug status plan monthlyFee extraFee trialEndsAt subscriptionEndsAt').lean(),
    BillingPayment.aggregate([{ $group: { _id: '$status', n: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
    BillingPayment.aggregate([
      { $match: { status: 'Verified', paymentDate: { $gte: monthStart } } },
      { $group: { _id: null, amount: { $sum: '$amount' }, n: { $sum: 1 } } }
    ]),
    Tenant.find({ status: { $in: ['Trial', 'Active'] } }).select('name slug status plan monthlyFee extraFee trialEndsAt subscriptionEndsAt contactNumber').lean()
  ])

  const C = Object.fromEntries(PAYMENT_STATUSES.map(s => [s, 0]))
  const pendingAmount = counts.find(c => c._id === 'Pending')?.amount || 0
  for (const c of counts) C[c._id] = c.n

  // Dapat singilin: lampas na o matatapos sa loob ng 7 araw
  const soon = addDays(today, 7)
  const dueSoon = tenants
    .map(t => ({ _id: t._id, name: t.name, slug: t.slug, contactNumber: t.contactNumber || '', ...dueInfo(t, defaultFee, today) }))
    .filter(t => t.dueDate && t.dueDate <= soon)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))

  res.json({
    today,
    counts: C,
    summary: {
      pendingAmount,
      collectedThisMonth: monthAgg[0]?.amount || 0,
      paymentsThisMonth: monthAgg[0]?.n || 0,
      // Inaasahang kita kada buwan mula sa mga Active
      expectedMonthly: tenants.filter(t => t.status === 'Active').reduce((s, t) => s + dueInfo(t, defaultFee, today).totalFee, 0),
      overdue: dueSoon.filter(t => t.daysLeft < 0).length,
      dueSoon: dueSoon.filter(t => t.daysLeft >= 0).length
    },
    dueSoon,
    rows: rows.map(p => ({
      ...p,
      tenant: p.tenant ? { _id: p.tenant._id, name: p.tenant.name, slug: p.tenant.slug, ...dueInfo(p.tenant, defaultFee, today) } : null
    }))
  })
})

router.get('/pending-count', async (req, res) => {
  res.json({ n: await BillingPayment.countDocuments({ status: 'Pending' }) })
})

// POST /billing/:id/verify { months, amount } → i-extend ang subscription
router.post('/:id/verify', async (req, res) => {
  const p0 = await BillingPayment.findById(oid(req.params.id)).lean()
  if (!p0) throw notFound('Walang ganitong bayad.')
  const months = monthsOf(req.body?.months ?? p0.months)
  const amount = req.body?.amount != null ? amountOf(req.body.amount) : p0.amount

  // Atomic: iisang beses lang mave-verify kahit dalawang beses napindot
  const p = await BillingPayment.findOneAndUpdate(
    { _id: p0._id, status: 'Pending' },
    { status: 'Verified', months, amount, reviewedBy: req.superAdmin.username, reviewedAt: new Date() },
    { returnDocument: 'after' }
  )
  if (!p) throw badRequest('Na-review na ang bayad na ito.')
  const { tenant, before, after } = await applyPayment(p.tenant, months)
  p.previousEndsAt = before
  p.extendedTo = after
  await p.save()
  await saLog(req, { event: 'PAYMENT_VERIFIED', tenant: tenant._id, detail: `₱${amount} · ${months} buwan → bayad hanggang ${after}` })
  res.json({ ok: true, extendedTo: after, status: tenant.status })
})

// POST /billing/:id/reject { reason }
router.post('/:id/reject', async (req, res) => {
  const reason = String(req.body?.reason || '').trim().slice(0, 300)
  if (!reason) throw badRequest('Ilagay ang dahilan (makikita ito ng Owner).')
  const p = await BillingPayment.findOneAndUpdate(
    { _id: oid(req.params.id), status: 'Pending' },
    { status: 'Rejected', rejectReason: reason, reviewedBy: req.superAdmin.username, reviewedAt: new Date() },
    { returnDocument: 'after' }
  )
  if (!p) throw badRequest('Wala o na-review na ang bayad na ito.')
  await saLog(req, { event: 'PAYMENT_REJECTED', tenant: p.tenant, detail: `₱${p.amount} · ${reason}` })
  res.json({ ok: true })
})

// POST /billing { tenantId, amount, months, method, referenceNumber, paymentDate, note }
// Direktang pagtala (hal. nagbayad nang cash) — Verified agad
router.post('/', async (req, res) => {
  const b = req.body || {}
  const tenantId = oid(b.tenantId, 'tindahan')
  const months = monthsOf(b.months)
  const amount = amountOf(b.amount)
  const method = BILLING_METHODS.includes(b.method) ? b.method : 'Cash'
  const paymentDate = String(b.paymentDate || toBusinessDate())
  if (!isValidDateKey(paymentDate)) throw badRequest('Invalid na petsa ng bayad.')
  if (!await Tenant.exists({ _id: tenantId })) throw notFound('Walang ganitong tindahan.')

  let p
  try {
    p = await BillingPayment.create({
      tenant: tenantId, method, amount, months, paymentDate,
      referenceNumber: String(b.referenceNumber || '').trim().slice(0, 60),
      note: String(b.note || '').trim().slice(0, 300),
      status: 'Verified', recordedBySuperAdmin: true, submittedByName: req.superAdmin.username,
      reviewedBy: req.superAdmin.username, reviewedAt: new Date()
    })
  } catch (err) {
    if (err.code === 11000) throw badRequest('Naitala na ang reference number na ito para sa tindahang ito.')
    throw err
  }
  const { tenant, before, after } = await applyPayment(tenantId, months)
  p.previousEndsAt = before
  p.extendedTo = after
  await p.save()
  await saLog(req, { event: 'PAYMENT_RECORDED', tenant: tenant._id, detail: `₱${amount} · ${method} · ${months} buwan → bayad hanggang ${after}` })
  res.status(201).json({ ok: true, extendedTo: after })
})

// Kung saan magbabayad ang mga tindahan
const settingsOut = s => ({ ...publicPayTo(s), messengerPage: messengerPageOf(s), defaultMonthlyFee: defaultFeeOf(s) })
router.get('/settings', async (req, res) => res.json(settingsOut(await getSetting('billing'))))

router.put('/settings', async (req, res) => {
  const b = req.body || {}
  const current = await getSetting('billing')
  const s = publicPayTo({ ...current, ...b }) // ang hindi ipinadala ay hindi binabago
  for (const k of Object.keys(s)) if (k !== 'qrImage') s[k] = s[k].trim().slice(0, k === 'instructions' ? 600 : 80)
  // Na-upload na larawan, https://... o larawan sa sariling site (/images/...). Bawal ang "//" (ibang host).
  s.qrImage = s.qrImage.trim()
  if (s.qrImage.startsWith('data:')) {
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(s.qrImage)) throw badRequest('PNG, JPG o WebP lang ang QR.')
  } else if (s.qrImage && (s.qrImage.length > 500 || !/^(https:\/\/\S+|\/(?!\/)[\w\-./]+)$/i.test(s.qrImage))) throw badRequest('QR: mag-upload ng larawan, o maglagay ng https://... o /images/...')
  if (s.qrImage.length > 700_000) throw badRequest('Masyadong malaki ang QR image (hanggang ~500 KB).')
  s.defaultMonthlyFee = b.defaultMonthlyFee === undefined ? defaultFeeOf(current) : amountOf(b.defaultMonthlyFee || 0)
  // Page kung saan magme-message ang bagong rehistro; blangko = walang Messenger na hakbang
  s.messengerPage = b.messengerPage === undefined ? messengerPageOf(current) : normalizeMessengerId(b.messengerPage, { preferUsername: true })
  if (s.messengerPage === null || (s.messengerPage && (!isMessengerLinkable(s.messengerPage) || s.messengerPage.startsWith('share/')))) throw badRequest('Facebook Page: ilagay ang username o link ng Page (hal. rdtsystemsph).')
  await setSetting('billing', s)
  await saLog(req, { event: 'TENANT_UPDATED', detail: 'Binago ang payment details ng billing' })
  res.json(s)
})

export default router
