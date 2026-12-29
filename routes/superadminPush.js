import { Router } from 'express'
import mongoose from 'mongoose'
import PushSubscription from '../models/PushSubscription.js'
import { badRequest, notFound } from '../utils/http.js'
import { getVapid, notifySuperAdmins } from '../utils/push.js'

/*
| Push notifications ng Super Admin — naka-mount sa /api/superadmin/push
| Isang subscription kada device; may sariling prefs (registration / login / bayad).
*/
const router = Router()

const endpointOf = v => {
  const e = String(v || '')
  if (!/^https:\/\/\S+$/.test(e) || e.length > 1000) throw badRequest('Invalid na push subscription.')
  return e
}
const prefsOf = (p = {}) => ({ registrations: p?.registrations !== false, logins: p.logins !== false, payments: p.payments !== false })
const deviceOf = s => ({
  _id: s._id,
  endpoint: s.endpoint,
  host: (() => { try { return new URL(s.endpoint).host } catch { return '' } })(),
  userAgent: s.userAgent,
  prefs: prefsOf(s.prefs),
  createdAt: s.createdAt,
  lastSentAt: s.lastSentAt
})

router.get('/', async (req, res) => {
  const { publicKey } = await getVapid()
  const subs = await PushSubscription.find({ superAdmin: req.superAdmin._id }).sort({ createdAt: -1 }).lean()
  res.json({ publicKey, devices: subs.map(deviceOf) })
})

// POST /push/subscribe { subscription: { endpoint, keys }, prefs }
router.post('/subscribe', async (req, res) => {
  const sub = req.body?.subscription || {}
  const endpoint = endpointOf(sub.endpoint)
  const keys = { p256dh: String(sub.keys?.p256dh || ''), auth: String(sub.keys?.auth || '') }
  if (!keys.p256dh || !keys.auth) throw badRequest('Invalid na push subscription.')
  const doc = await PushSubscription.findOneAndUpdate(
    { endpoint },
    { superAdmin: req.superAdmin._id, endpoint, keys, prefs: prefsOf(req.body?.prefs), userAgent: String(req.get('user-agent') || '').slice(0, 300) },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  ).lean()
  res.json(deviceOf(doc))
})

// PATCH /push/prefs { endpoint, prefs }
router.patch('/prefs', async (req, res) => {
  const doc = await PushSubscription.findOneAndUpdate(
    { endpoint: endpointOf(req.body?.endpoint), superAdmin: req.superAdmin._id },
    { prefs: prefsOf(req.body?.prefs) },
    { returnDocument: 'after' }
  ).lean()
  if (!doc) throw notFound('Hindi naka-subscribe ang device na ito.')
  res.json(deviceOf(doc))
})

router.post('/unsubscribe', async (req, res) => {
  await PushSubscription.deleteOne({ endpoint: endpointOf(req.body?.endpoint), superAdmin: req.superAdmin._id })
  res.json({ ok: true })
})

// Tanggalin ang ibang device (hal. nawalang cellphone)
router.delete('/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw badRequest('Invalid na ID.')
  await PushSubscription.deleteOne({ _id: req.params.id, superAdmin: req.superAdmin._id })
  res.json({ ok: true })
})

// POST /push/test { endpoint } → subukang magpadala sa device na ito
router.post('/test', async (req, res) => {
  const endpoint = endpointOf(req.body?.endpoint)
  if (!await PushSubscription.exists({ endpoint, superAdmin: req.superAdmin._id })) throw notFound('Hindi naka-subscribe ang device na ito.')
  const sent = await notifySuperAdmins('test', { title: '🔔 Kainan POS', body: 'Gumagana ang notifications sa device na ito.', url: '/superadmin' }, { endpoint })
  if (!sent) throw badRequest('Hindi naipadala. Subukang i-off at i-on ulit ang notifications.')
  res.json({ ok: true })
})

export default router
