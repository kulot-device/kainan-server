import { Router } from 'express'
import Tenant from '../models/Tenant.js'
import { activeAnnouncements } from '../models/Announcement.js'
import ExpansionRequest from '../models/ExpansionRequest.js'
import { expansionLabel } from '../utils/expansion.js'
import { protect } from '../middleware/auth.js'
import { dueInfo } from '../utils/billing.js'

/*
| Mga abiso mula sa Super Admin para sa tindahan.
|  GET /notices        → forced message + aktibong announcements (pinu-poll ng app)
|  GET /notices/login  → announcements na para sa login page (walang login)
*/
const router = Router()

router.get('/login', async (req, res) => {
  res.json(await activeAnnouncements(null, { showOnLogin: true }))
})

router.get('/', protect, async (req, res) => {
  const [t, announcements, reviewed] = await Promise.all([
    Tenant.findById(req.tenantId).select('forcedMessage forcedAt').lean(),
    activeAnnouncements(req.tenantId),
    // Resulta ng hiling na dagdag na branch o negosyo na hindi pa nakikita ng Owner
    req.user.role === 'Owner' ? ExpansionRequest.find({ tenant: req.tenantId, status: { $in: ['Approved', 'Rejected'] }, seenAt: null }).sort({ reviewedAt: -1 }).limit(5).lean() : []
  ])
  // Paalala sa Owner kapag malapit na o lampas na ang bayad
  const due = req.user.role === 'Owner' ? dueInfo(req.tenant) : null
  const billing = due && due.daysLeft !== null && due.daysLeft <= 7 ? { status: due.status, dueDate: due.dueDate, daysLeft: due.daysLeft } : null
  res.json({ forcedMessage: t?.forcedMessage || '', forcedAt: t?.forcedAt || null, announcements, billing, expansions: reviewed.map(r => ({ _id: r._id, status: r.status, label: expansionLabel(r), branch: r.branch, reason: r.rejectReason })) })
})

export default router
