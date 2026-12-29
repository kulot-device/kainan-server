import { Router } from 'express'
import Tenant from '../models/Tenant.js'
import { activeAnnouncements } from '../models/Announcement.js'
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
  const [t, announcements] = await Promise.all([
    Tenant.findById(req.tenantId).select('forcedMessage forcedAt').lean(),
    activeAnnouncements(req.tenantId)
  ])
  // Paalala sa Owner kapag malapit na o lampas na ang bayad
  const due = req.user.role === 'Owner' ? dueInfo(req.tenant) : null
  const billing = due && due.daysLeft !== null && due.daysLeft <= 7 ? { status: due.status, dueDate: due.dueDate, daysLeft: due.daysLeft } : null
  res.json({ forcedMessage: t?.forcedMessage || '', forcedAt: t?.forcedAt || null, announcements, billing })
})

export default router
