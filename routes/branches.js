import { Router } from 'express'
import Branch from '../models/Branch.js'
import Order from '../models/Order.js'
import Expense from '../models/Expense.js'
import EmployeeAdvance from '../models/EmployeeAdvance.js'
import CashSession from '../models/CashSession.js'
import Employee from '../models/Employee.js'
import InventoryTransaction from '../models/InventoryTransaction.js'
import HistoricalDay from '../models/HistoricalDay.js'
import { protect, requireRole } from '../middleware/auth.js'
import { badRequest, notFound, pick } from '../utils/http.js'
import { syncExtraFee } from '../utils/expansion.js'

const router = Router()
router.use(protect)

const FIELDS = ['name', 'code', 'address', 'contactNumber', 'tableCount', 'isActive']

router.get('/', async (req, res) => {
  const filter = { tenant: req.tenantId }
  const u = req.user
  if (!(u.role === 'Owner' || u.allBranches)) filter._id = { $in: u.branches }
  res.json(await Branch.find(filter).sort({ createdAt: 1 }))
})

// May bayad ang dagdag na branch, kaya dumadaan sa approval (routes/expansions.js)
router.post('/', requireRole('Owner'), () => {
  throw badRequest('Kailangan ng approval ng admin ang bagong branch. I-refresh ang app at gamitin ang Humiling ng Branch.')
})

router.put('/:id', requireRole('Owner'), async (req, res) => {
  const branch = await Branch.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!branch) throw notFound('Hindi nahanap ang branch.')
  const data = pick(req.body, FIELDS)

  if (data.isActive === false && branch.isActive) {
    const active = await Branch.countDocuments({ tenant: req.tenantId, isActive: true })
    if (active <= 1) throw badRequest('Kailangang may kahit isang aktibong branch.')
  }
  if (data.isActive && !branch.isActive && branch.extraFee > 0) {
    throw badRequest('May dagdag na bayad ang branch na ito. Humiling na buksan ulit para ma-approve ng admin.')
  }
  const limit = req.tenant.limits?.branches || 0
  if (data.isActive && !branch.isActive && limit &&
      await Branch.countDocuments({ tenant: req.tenantId, isActive: true }) >= limit) {
    throw badRequest(`Hanggang ${limit} branch lang ang plan ninyo. Makipag-ugnayan sa admin para dagdagan.`)
  }
  Object.assign(branch, data)
  try {
    await branch.save()
  } catch (e) {
    if (e.code === 11000) throw badRequest('May branch na ganyan ang pangalan.')
    throw e
  }
  await syncExtraFee(req.tenantId)
  res.json(branch)
})

router.delete('/:id', requireRole('Owner'), async (req, res) => {
  const branch = await Branch.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!branch) throw notFound('Hindi nahanap ang branch.')
  const q = { tenant: req.tenantId, branch: branch._id }
  const checks = [
    [Order, 'orders'], [Expense, 'gastos'], [CashSession, 'kaha'], [Employee, 'empleyado'], [EmployeeAdvance, 'cash advance'],
    [InventoryTransaction, 'galaw ng stock'], [HistoricalDay, 'na-import na records']
  ]
  for (const [Model, what] of checks) {
    if (await Model.exists(q)) throw badRequest(`May ${what} na ang branch na ito. I-deactivate na lang sa halip na burahin.`)
  }
  const count = await Branch.countDocuments({ tenant: req.tenantId, business: branch.business })
  if (count <= 1) throw badRequest('Hindi pwedeng burahin ang nag-iisang branch ng negosyo.')
  await branch.deleteOne()
  await syncExtraFee(req.tenantId)
  res.json({ ok: true })
})

export default router
