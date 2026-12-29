import { Router } from 'express'
import mongoose from 'mongoose'
import Branch from '../models/Branch.js'
import Business from '../models/Business.js'
import ExpansionRequest from '../models/ExpansionRequest.js'
import { logActivity } from '../models/ActivityLog.js'
import { protect, requireRole } from '../middleware/auth.js'
import { BUSINESS_TYPES, getPreset } from '../presets/index.js'
import { expansionLabel, extraFeeSetting } from '../utils/expansion.js'
import { dueInfo, defaultMonthlyFee } from '../utils/billing.js'
import { alertExpansion } from '../utils/push.js'
import { badRequest, notFound } from '../utils/http.js'

/*
|--------------------------------------------------------------------------
| Dagdag na branch o negosyo (Owner lang)
|--------------------------------------------------------------------------
|  GET    /expansions        → bayad, mga negosyo, mga hiling
|  POST   /expansions        → bagong hiling (Pending hanggang i-review ng Super Admin)
|  DELETE /expansions/:id    → bawiin ang hiling na hindi pa nare-review
|  POST   /expansions/seen   → nakita na ang resulta (para mawala ang abiso)
*/
const router = Router()
router.use(protect, requireRole('Owner'))

const FIELDS = '_id kind status business branch data note fee rejectReason requestedByName reviewedAt createdAt'
const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

router.get('/', async (req, res) => {
  const [fee, defaultFee, businesses, requests] = await Promise.all([
    extraFeeSetting(),
    defaultMonthlyFee(),
    Business.find({ tenant: req.tenantId }).select('name businessType themeColor').sort({ createdAt: 1 }).lean(),
    ExpansionRequest.find({ tenant: req.tenantId }).select(FIELDS).sort({ createdAt: -1 }).limit(30).lean()
  ])
  const { monthlyFee, extraFee, totalFee } = dueInfo(req.tenant, defaultFee)
  res.json({
    fee,
    monthlyFee,
    extraFee,
    totalFee,
    businesses: [{ _id: null, name: req.tenant.name, businessType: req.tenant.businessType, themeColor: req.tenant.themeColor }, ...businesses],
    requests
  })
})

router.post('/', async (req, res) => {
  const b = req.body || {}
  const tenant = req.tenantId
  const kind = b.kind
  const data = {}
  let business = null
  let branch = null

  if (kind === 'reactivate') {
    branch = mongoose.isValidObjectId(b.branch) ? await Branch.findOne({ _id: b.branch, tenant }).lean() : null
    if (!branch) throw notFound('Hindi nahanap ang branch.')
    if (branch.isActive) throw badRequest('Aktibo na ang branch na ito.')
    business = branch.business || null
    data.branchName = branch.name
  } else if (kind === 'branch' || kind === 'business') {
    data.branchName = str(b.branchName, 60) || (kind === 'business' ? 'Main Branch' : '')
    if (!data.branchName) throw badRequest('Ilagay ang pangalan ng branch.')
    data.code = str(b.code, 10).toUpperCase()
    data.address = str(b.address, 200)
    data.contactNumber = str(b.contactNumber, 40)

    let settings = req.tenant.settings
    if (kind === 'business') {
      data.businessName = str(b.businessName, 80)
      if (data.businessName.length < 2) throw badRequest('Ilagay ang pangalan ng negosyo.')
      if (!BUSINESS_TYPES.includes(b.businessType)) throw badRequest('Pumili ng uri ng negosyo.')
      data.businessType = b.businessType
      data.withSampleMenu = b.withSampleMenu === true
      settings = getPreset(b.businessType).settings
    } else {
      if (b.business) {
        const doc = mongoose.isValidObjectId(b.business) ? await Business.findOne({ _id: b.business, tenant }).lean() : null
        if (!doc) throw notFound('Hindi nahanap ang negosyo.')
        business = doc._id
        settings = doc.settings
      }
      if (await Branch.exists({ tenant, business, name: data.branchName })) throw badRequest('May branch na ganyan ang pangalan.')
    }
    const tables = Math.trunc(Number(b.tableCount ?? 10))
    if (!(tables >= 0 && tables <= 200)) throw badRequest('0 hanggang 200 na mesa lang.')
    data.tableCount = settings.useTables ? tables : 0
  } else throw badRequest('Hindi kilalang hiling.')

  const pending = await ExpansionRequest.find({ tenant, status: 'Pending' }).lean()
  if (pending.length >= 5) throw badRequest('May 5 hiling pang hinihintay ma-review. Hintayin muna ang mga iyon.')
  const same = r => r.kind === kind && String(r.business) === String(business) &&
    r.data.branchName === data.branchName && (r.data.businessName || '') === (data.businessName || '')
  if (pending.some(same)) throw badRequest('Naipadala na ang hiling na ito.')

  const r = await ExpansionRequest.create({
    tenant, kind, business, branch: branch?._id ?? null, data,
    note: str(b.note, 300), fee: await extraFeeSetting(),
    requestedBy: req.user._id, requestedByName: req.user.name || req.user.username
  })
  await logActivity(req, {
    event: 'EXPANSION_REQUESTED', tenant, user: req.user._id, username: req.user.username,
    actor: req.impersonatedBy || '', detail: `${expansionLabel(r)} · +₱${r.fee}/buwan`
  })
  alertExpansion(req.tenant, expansionLabel(r), r.fee)
  res.status(201).json(await ExpansionRequest.findById(r._id).select(FIELDS).lean())
})

router.post('/seen', async (req, res) => {
  await ExpansionRequest.updateMany({ tenant: req.tenantId, status: { $in: ['Approved', 'Rejected'] }, seenAt: null }, { seenAt: new Date() })
  res.json({ ok: true })
})

router.delete('/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound('Hindi nahanap ang hiling.')
  const r = await ExpansionRequest.findOneAndUpdate(
    { _id: req.params.id, tenant: req.tenantId, status: 'Pending' }, { status: 'Cancelled' })
  if (!r) throw badRequest('Wala o na-review na ang hiling na ito.')
  res.json({ ok: true })
})

export default router
