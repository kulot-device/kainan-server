import { Router } from 'express'
import BillingPayment, { BILLING_METHODS } from '../models/BillingPayment.js'
import { getSetting } from '../models/PlatformSetting.js'
import { logActivity } from '../models/ActivityLog.js'
import { protect, requireRole } from '../middleware/auth.js'
import { badRequest, forbidden } from '../utils/http.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'
import { dueInfo, defaultFeeOf } from '../utils/billing.js'
import { alertPayment } from '../utils/push.js'

/*
|--------------------------------------------------------------------------
| Billing ng tindahan (Owner lang)
|--------------------------------------------------------------------------
|  GET  /billing           → plan, hanggang kailan bayad, saan magbabayad, mga bayad
|  POST /billing/payments  → magsumite ng bayad (Pending hanggang i-verify ng Super Admin)
*/
const router = Router()
router.use(protect, requireRole('Owner'))

export const PAYMENT_FIELDS = '_id method referenceNumber amount months paymentDate note status rejectReason reviewedAt extendedTo recordedBySuperAdmin submittedByName createdAt'
const NEEDS_REFERENCE = ['GCash', 'Maya', 'Bank']

export function publicPayTo (s = {}) {
  const pick = k => String(s[k] || '')
  return {
    gcashName: pick('gcashName'),
    gcashNumber: pick('gcashNumber'),
    mayaName: pick('mayaName'),
    mayaNumber: pick('mayaNumber'),
    bankName: pick('bankName'),
    bankAccountName: pick('bankAccountName'),
    bankAccountNumber: pick('bankAccountNumber'),
    qrImage: pick('qrImage'),
    instructions: pick('instructions')
  }
}

router.get('/', async (req, res) => {
  const [settings, payments] = await Promise.all([
    getSetting('billing'),
    BillingPayment.find({ tenant: req.tenantId }).select(PAYMENT_FIELDS).sort({ createdAt: -1 }).limit(60).lean()
  ])
  res.json({ ...dueInfo(req.tenant, defaultFeeOf(settings)), payTo: publicPayTo(settings), payments })
})

router.post('/payments', async (req, res) => {
  if (req.impersonatedBy) throw forbidden('Ang Owner ang dapat magsumite ng bayad. Gamitin ang Billing ng Super Admin para magtala.')
  const b = req.body || {}
  const method = BILLING_METHODS.includes(b.method) ? b.method : 'GCash'
  const referenceNumber = String(b.referenceNumber || '').trim().slice(0, 60)
  const amount = Math.round(Number(b.amount) * 100) / 100
  const months = Math.trunc(Number(b.months) || 1)
  const paymentDate = String(b.paymentDate || toBusinessDate())
  const note = String(b.note || '').trim().slice(0, 300)

  if (!(amount > 0) || amount > 1_000_000) throw badRequest('Ilagay ang halagang binayad.')
  if (months < 1 || months > 24) throw badRequest('1 hanggang 24 na buwan lang.')
  if (NEEDS_REFERENCE.includes(method) && !referenceNumber) throw badRequest(`Ilagay ang reference number ng ${method}.`)
  if (!isValidDateKey(paymentDate) || paymentDate > toBusinessDate()) throw badRequest('Invalid na petsa ng bayad.')

  const pending = await BillingPayment.countDocuments({ tenant: req.tenantId, status: 'Pending' })
  if (pending >= 5) throw badRequest('May 5 bayad pang hinihintay ma-verify. Hintayin muna ang mga iyon.')

  let p
  try {
    p = await BillingPayment.create({
      tenant: req.tenantId, method, referenceNumber, amount, months, paymentDate, note,
      submittedBy: req.user._id, submittedByName: req.user.name || req.user.username
    })
  } catch (err) {
    if (err.code === 11000) throw badRequest('Naisumite na ang reference number na ito.')
    throw err
  }
  await logActivity(req, {
    event: 'PAYMENT_SUBMITTED', tenant: req.tenantId, user: req.user._id, username: req.user.username,
    detail: `₱${amount} · ${method}${referenceNumber ? ` #${referenceNumber}` : ''} · ${months} buwan`
  })
  alertPayment(req.tenant, p)
  res.status(201).json(await BillingPayment.findById(p._id).select(PAYMENT_FIELDS).lean())
})

export default router
