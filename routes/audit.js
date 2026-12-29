import { Router } from 'express'
import AuditLog, { AUDIT_ACTIONS } from '../models/AuditLog.js'
import Order from '../models/Order.js'
import { protect, requireRole, withBranch } from '../middleware/auth.js'
import { badRequest } from '../utils/http.js'
import { toBusinessDate, isValidDateKey, dateRange } from '../utils/dates.js'

const router = Router()
router.use(protect, requireRole('Owner', 'Manager'))

/*
| GET /audit?from&to&action — mga sensitibong aksyon (Owner/Manager)
| X-Branch-Id: isang branch o "all"
*/
router.get('/', withBranch({ allowAll: true }), async (req, res) => {
  const to = isValidDateKey(req.query.to) ? req.query.to : toBusinessDate()
  const from = isValidDateKey(req.query.from) ? req.query.from : to
  if (from > to) throw badRequest('Mali ang range ng petsa.')
  if (dateRange(from, to).length > 366) throw badRequest('Hanggang 1 taon lang ang range.')

  const filter = { tenant: req.tenantId, branch: { $in: req.branchIds }, businessDate: { $gte: from, $lte: to } }
  if (req.query.action) {
    const actions = String(req.query.action).split(',').filter(a => AUDIT_ACTIONS.includes(a) || a.endsWith('.'))
    filter.$or = actions.map(a => a.endsWith('.') ? { action: { $regex: `^${a.replace('.', '\\.')}` } } : { action: a })
  }
  const logs = await AuditLog.find(filter)
    .sort({ createdAt: -1 })
    .limit(500)
    .populate('user', 'name username role')
    .populate('branch', 'name')
    .lean()

  const counts = {}
  for (const l of logs) counts[l.action] = (counts[l.action] || 0) + 1
  res.json({ from, to, actions: AUDIT_ACTIONS, counts, logs })
})

// Buong kasaysayan ng isang order (edits + audit)
router.get('/orders/:id', withBranch({ allowAll: true }), async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, tenant: req.tenantId, branch: { $in: req.branchIds } })
    .populate('edits.by', 'name username').populate('cashier', 'name username').populate('voidedBy', 'name username')
    .lean()
  const logs = await AuditLog.find({ tenant: req.tenantId, order: req.params.id }).sort({ createdAt: 1 })
    .populate('user', 'name username').lean()
  res.json({ order, logs })
})

export default router
