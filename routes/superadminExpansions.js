import { Router } from 'express'
import mongoose from 'mongoose'
import Branch from '../models/Branch.js'
import Business from '../models/Business.js'
import ExpansionRequest, { EXPANSION_STATUSES } from '../models/ExpansionRequest.js'
import { setSetting } from '../models/PlatformSetting.js'
import { logActivity } from '../models/ActivityLog.js'
import { expansionLabel, extraFeeSetting, fulfillExpansion, syncExtraFee } from '../utils/expansion.js'
import { dueInfo, defaultMonthlyFee } from '../utils/billing.js'
import { badRequest, notFound } from '../utils/http.js'

/*
|--------------------------------------------------------------------------
| Mga hiling na dagdag na branch o negosyo — /api/superadmin/expansions
|--------------------------------------------------------------------------
*/
const router = Router()

const oid = v => {
  if (!mongoose.isValidObjectId(v)) throw badRequest('Invalid na ID.')
  return new mongoose.Types.ObjectId(String(v))
}
const feeOf = v => {
  const n = Math.round(Number(v) * 100) / 100
  if (v === '' || v === null || !(n >= 0) || n > 100000) throw badRequest('Invalid na halaga.')
  return n
}
const saLog = (req, data) => logActivity(req, { actor: req.superAdmin.username, username: req.superAdmin.username, ...data })

router.get('/pending-count', async (req, res) => {
  res.json({ n: await ExpansionRequest.countDocuments({ status: 'Pending' }) })
})

router.get('/', async (req, res) => {
  const filter = EXPANSION_STATUSES.includes(req.query.status) ? { status: req.query.status } : { status: { $ne: 'Cancelled' } }
  const [fee, defaultFee, rows, pending] = await Promise.all([
    extraFeeSetting(),
    defaultMonthlyFee(),
    ExpansionRequest.find(filter).sort({ createdAt: -1 }).limit(200)
      .populate('tenant', 'name slug status plan monthlyFee extraFee trialEndsAt subscriptionEndsAt').populate('business', 'name').lean(),
    ExpansionRequest.countDocuments({ status: 'Pending' })
  ])
  res.json({
    fee,
    pending,
    rows: rows.map(r => ({
      ...r,
      businessName: r.data.businessName || r.business?.name || r.tenant?.name || '',
      tenant: r.tenant ? { _id: r.tenant._id, name: r.tenant.name, slug: r.tenant.slug, ...dueInfo(r.tenant, defaultFee) } : null
    }))
  })
})

// Presyo kada dagdag; para sa mga susunod na hiling lang
router.put('/settings', async (req, res) => {
  const fee = feeOf(req.body?.fee)
  await setSetting('expansion', { fee })
  await saLog(req, { event: 'TENANT_UPDATED', detail: `Bayad kada dagdag na branch/negosyo: ₱${fee}` })
  res.json({ fee })
})

router.post('/:id/approve', async (req, res) => {
  const p = await ExpansionRequest.findById(oid(req.params.id)).lean()
  if (!p) throw notFound('Walang ganitong hiling.')
  const fee = req.body?.fee === undefined ? p.fee : feeOf(req.body.fee)
  // Atomic: isang beses lang malilikha kahit dalawang beses napindot
  const r = await ExpansionRequest.findOneAndUpdate(
    { _id: p._id, status: 'Pending' },
    { status: 'Approved', fee, reviewedBy: req.superAdmin.username, reviewedAt: new Date() },
    { returnDocument: 'after' }
  )
  if (!r) throw badRequest('Na-review na ang hiling na ito.')
  try {
    const { business, branch } = await fulfillExpansion(r)
    r.business = business
    r.branch = branch._id
    await r.save()
  } catch (err) {
    await ExpansionRequest.updateOne({ _id: r._id }, { status: 'Pending', fee: p.fee, reviewedBy: '', reviewedAt: null })
    throw err
  }
  await saLog(req, { event: 'EXPANSION_APPROVED', tenant: r.tenant, detail: `${expansionLabel(r)} · +₱${fee}/buwan` })
  res.json({ ok: true })
})

router.post('/:id/reject', async (req, res) => {
  const reason = String(req.body?.reason || '').trim().slice(0, 300)
  if (!reason) throw badRequest('Ilagay ang dahilan (makikita ito ng Owner).')
  const r = await ExpansionRequest.findOneAndUpdate(
    { _id: oid(req.params.id), status: 'Pending' },
    { status: 'Rejected', rejectReason: reason, reviewedBy: req.superAdmin.username, reviewedAt: new Date() },
    { returnDocument: 'after' }
  )
  if (!r) throw badRequest('Wala o na-review na ang hiling na ito.')
  await saLog(req, { event: 'EXPANSION_REJECTED', tenant: r.tenant, detail: `${expansionLabel(r)} · ${reason}` })
  res.json({ ok: true })
})

// Baguhin ang dagdag na bayad ng isang branch na nagawa na
router.patch('/branches/:id', async (req, res) => {
  const b = await Branch.findById(oid(req.params.id))
  if (!b) throw notFound('Hindi nahanap ang branch.')
  const fee = feeOf(req.body?.extraFee)
  const before = b.extraFee || 0
  b.extraFee = fee
  await b.save()
  const extraFee = await syncExtraFee(b.tenant)
  await saLog(req, { event: 'TENANT_UPDATED', tenant: b.tenant, detail: `Dagdag na bayad ng ${b.name}: ₱${before} → ₱${fee}` })
  res.json({ ok: true, extraFee })
})

export const businessNames = async tenantId => new Map(
  (await Business.find({ tenant: tenantId }).select('name').lean()).map(b => [String(b._id), b.name]))

export default router
