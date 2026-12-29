import { Router } from 'express'
import User from '../models/User.js'
import MenuItem from '../models/MenuItem.js'
import Employee from '../models/Employee.js'
import InventoryItem from '../models/InventoryItem.js'
import CashSession from '../models/CashSession.js'
import Order from '../models/Order.js'
import { protect, withBranch } from '../middleware/auth.js'
import { badRequest } from '../utils/http.js'

/*
| Setup wizard ng bagong user.
| GET  /onboarding  → mga bilang na ginagamit para kusang ma-check ang
|                     mga hakbang (kada branch na naka-select)
| PUT  /onboarding  → i-save ang minarkahang hakbang at kung tapos na
| Nasa user mismo ang estado, kaya susunod sa kahit anong device.
*/
const router = Router()
router.use(protect)

const STEP_KEY = /^[a-z][a-z0-9-]{0,31}$/

export const onboardingState = u => ({
  done: !!u.onboarding?.doneAt,
  steps: u.onboarding?.steps || []
})

router.get('/', withBranch(), async (req, res) => {
  const t = req.tenantId
  const b = req.branchId
  const isAdmin = ['Owner', 'Manager'].includes(req.user.role)

  const [staff, menuItems, recipes, employees, inventory, cashSessions, orders] = await Promise.all([
    req.user.role === 'Owner' ? User.countDocuments({ tenant: t, role: { $ne: 'Owner' } }) : 0,
    isAdmin ? MenuItem.countDocuments({ tenant: t, business: req.businessId }) : 0,
    isAdmin ? MenuItem.countDocuments({ tenant: t, business: req.businessId, $or: [{ 'recipe.0': { $exists: true } }, { 'sizes.recipe.0': { $exists: true } }] }) : 0,
    isAdmin ? Employee.countDocuments({ tenant: t, branch: b, isActive: true }) : 0,
    isAdmin ? InventoryItem.countDocuments({ tenant: t, business: req.businessId, isActive: true }) : 0,
    CashSession.countDocuments({ tenant: t, branch: b }),
    Order.countDocuments({ tenant: t, branch: b })
  ])

  res.json({
    ...onboardingState(req.user),
    counts: { staff, menuItems, recipes, employees, inventory, cashSessions, orders },
    branch: { name: req.branch.name, tableCount: req.branch.tableCount, address: req.branch.address || '' }
  })
})

router.put('/', async (req, res) => {
  const { steps, done } = req.body || {}
  const update = {}
  if (steps !== undefined) {
    if (!Array.isArray(steps) || steps.length > 30 || !steps.every(s => typeof s === 'string' && STEP_KEY.test(s))) {
      throw badRequest('Hindi tamang listahan ng hakbang.')
    }
    update['onboarding.steps'] = [...new Set(steps)]
  }
  if (done !== undefined) update['onboarding.doneAt'] = done ? new Date() : null

  const user = await User.findOneAndUpdate(
    { _id: req.user._id, tenant: req.tenantId },
    { $set: update },
    { returnDocument: 'after' }
  )
  res.json(onboardingState(user))
})

export default router
