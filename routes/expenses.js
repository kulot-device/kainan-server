import { Router } from 'express'
import mongoose from 'mongoose'
import Expense from '../models/Expense.js'
import EmployeeAdvance, { salaryCategory } from '../models/EmployeeAdvance.js'
import { protect, requireRole, withBranch } from '../middleware/auth.js'
import { badRequest, notFound, pick, round2 } from '../utils/http.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'

const router = Router()
router.use(protect)

const FIELDS = ['description', 'category', 'amount', 'quantity', 'unit', 'date', 'paidFrom', 'remarks']

function clean (req, data) {
  if (data.description !== undefined && !String(data.description).trim()) throw badRequest('Ilagay ang description.')
  if (data.category !== undefined && !req.settings.expenseCategories.includes(data.category)) {
    throw badRequest('Invalid na category.')
  }
  if (data.amount !== undefined) {
    data.amount = round2(data.amount)
    if (!(data.amount >= 0)) throw badRequest('Invalid na halaga.')
  }
  if (data.date !== undefined && !isValidDateKey(data.date)) throw badRequest('Invalid na petsa.')
  return data
}

router.get('/', requireRole('Owner', 'Manager', 'Cashier'), withBranch(), async (req, res) => {
  const filter = { tenant: req.tenantId, branch: req.branchId }
  const from = isValidDateKey(req.query.from) ? req.query.from : toBusinessDate()
  const to = isValidDateKey(req.query.to) ? req.query.to : from
  // Cashier: ngayong araw lang
  filter.date = req.user.role === 'Cashier' ? toBusinessDate() : { $gte: from, $lte: to }
  const list = await Expense.find(filter).sort({ date: -1, createdAt: -1 }).populate('recordedBy', 'name username').lean()
  if (req.user.role === 'Cashier') return res.json(list)

  // Kaltas sa cash advance: bahagi ng sahod na naunang naibigay. Sa Cash Advance ito binabago.
  const cuts = await EmployeeAdvance.find({ ...filter, source: 'Salary' })
    .populate('employee', 'name').populate('recordedBy', 'name username').lean()
  const category = salaryCategory(req.settings)
  res.json([...list, ...cuts.map(c => ({
    _id: c._id, description: `Kaltas sa cash advance: ${c.employee?.name || '—'}`, category, amount: c.amount, quantity: 1, unit: '',
    date: c.date, paidFrom: 'Advance', remarks: c.remarks, recordedBy: c.recordedBy, createdAt: c.createdAt
  }))].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt))
})

router.post('/', requireRole('Owner', 'Manager', 'Cashier'), withBranch(), async (req, res) => {
  const data = clean(req, pick(req.body, FIELDS))
  if (!data.description || !data.category || data.amount === undefined) {
    throw badRequest('Kumpletuhin ang description, category at halaga.')
  }
  if (req.user.role === 'Cashier' || !data.date) data.date = toBusinessDate()
  const exp = await Expense.create({ ...data, tenant: req.tenantId, branch: req.branchId, recordedBy: req.user._id })
  res.status(201).json(exp)
})

async function load (req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound()
  const exp = await Expense.findOne({ _id: req.params.id, tenant: req.tenantId, branch: req.branchId })
  if (!exp) throw notFound('Hindi nahanap ang expense.')
  return exp
}

router.put('/:id', requireRole('Owner', 'Manager'), withBranch(), async (req, res) => {
  const exp = await load(req)
  Object.assign(exp, clean(req, pick(req.body, FIELDS)))
  await exp.save()
  res.json(exp)
})

router.delete('/:id', requireRole('Owner', 'Manager'), withBranch(), async (req, res) => {
  const exp = await load(req)
  await exp.deleteOne()
  res.json({ ok: true })
})

export default router
