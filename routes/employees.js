import { Router } from 'express'
import mongoose from 'mongoose'
import Employee from '../models/Employee.js'
import Attendance, { ATTENDANCE_STATUSES, PAY_DAYS } from '../models/Attendance.js'
import EmployeeAdvance, { advanceBalances } from '../models/EmployeeAdvance.js'
import { protect, requireRole, withBranch, accessibleBranchIds } from '../middleware/auth.js'
import { badRequest, notFound, forbidden, round2 } from '../utils/http.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'

/* ================================================================== */
/* EMPLOYEES  (/api/employees) — Owner at Manager                       */
/* ================================================================== */

export const employeesRouter = Router()
employeesRouter.use(protect, requireRole('Owner', 'Manager'))

const sameId = (a, b) => String(a) === String(b)

async function assertBranch (req, branchId) {
  if (!mongoose.isValidObjectId(branchId)) throw badRequest('Pumili ng branch.')
  const allowed = await accessibleBranchIds(req.user)
  if (!allowed.some(id => sameId(id, branchId))) throw forbidden('Wala kang access sa branch na iyon.')
}

function cleanEmployee (body) {
  const out = {}
  for (const k of ['name', 'code', 'position', 'contactNumber']) {
    if (body[k] !== undefined) out[k] = String(body[k] ?? '').trim()
  }
  if (body.dailyRate !== undefined) {
    const r = round2(body.dailyRate || 0)
    if (!(r >= 0)) throw badRequest('Invalid na daily rate.')
    out.dailyRate = r
  }
  if (body.isActive !== undefined) out.isActive = Boolean(body.isActive)
  return out
}

// ?branch=all para sa lahat ng branch na may access
employeesRouter.get('/', withBranch({ allowAll: true }), async (req, res) => {
  const filter = { tenant: req.tenantId, branch: { $in: req.branchIds } }
  if (req.query.active === '1') filter.isActive = true
  res.json(await Employee.find(filter).sort({ isActive: -1, name: 1 }).collation({ locale: 'en', numericOrdering: true }).populate('branch', 'name').lean())
})

employeesRouter.post('/', async (req, res) => {
  const data = cleanEmployee(req.body || {})
  if (!data.name) throw badRequest('Ilagay ang pangalan.')
  await assertBranch(req, req.body?.branch)
  const e = await Employee.create({ ...data, branch: req.body.branch, tenant: req.tenantId })
  res.status(201).json(await e.populate('branch', 'name'))
})

async function findOwnEmployee (req) {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound()
  const e = await Employee.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!e) throw notFound('Hindi nahanap ang empleyado.')
  await assertBranch(req, e.branch)
  return e
}

employeesRouter.put('/:id', async (req, res) => {
  const e = await findOwnEmployee(req)
  const data = cleanEmployee(req.body || {})
  if (data.name === '') throw badRequest('Ilagay ang pangalan.')
  if (req.body?.branch && !sameId(req.body.branch, e.branch)) {
    await assertBranch(req, req.body.branch)
    e.branch = req.body.branch
  }
  Object.assign(e, data)
  await e.save()
  res.json(await e.populate('branch', 'name'))
})

employeesRouter.delete('/:id', async (req, res) => {
  const e = await findOwnEmployee(req)
  if (await Attendance.exists({ tenant: req.tenantId, employee: e._id })) {
    throw badRequest('May attendance na ang empleyadong ito. I-deactivate na lang.')
  }
  if (await EmployeeAdvance.exists({ tenant: req.tenantId, employee: e._id })) {
    throw badRequest('May record ng cash advance ang empleyadong ito. I-deactivate na lang.')
  }
  await e.deleteOne()
  res.json({ ok: true })
})

/* ================================================================== */
/* ATTENDANCE  (/api/attendance)                                        */
/* ================================================================== */

export const attendanceRouter = Router()
attendanceRouter.use(protect)

const POS_ROLES = requireRole('Owner', 'Manager', 'Cashier')
const isAdmin = req => ['Owner', 'Manager'].includes(req.user.role)

function resolveDate (req, raw) {
  const today = toBusinessDate()
  if (!raw) return today
  if (!isValidDateKey(raw)) throw badRequest('Invalid na petsa.')
  if (raw > today) throw badRequest('Hindi pwede ang petsa sa hinaharap.')
  if (raw !== today && !isAdmin(req)) throw badRequest('Ngayong araw lang ang pwede sa Cashier.')
  return raw
}

/*
| GET /attendance?date= → listahan ng attendance sa branch:
| mga aktibong empleyado ng branch + sinumang pumasok dito sa araw na iyon
| (hal. reliever mula sa ibang branch).
*/
attendanceRouter.get('/', POS_ROLES, withBranch(), async (req, res) => {
  const date = resolveDate(req, req.query.date)
  const records = await Attendance.find({ tenant: req.tenantId, date })
    .populate('recordedBy', 'name username').lean()
  const here = records.filter(r => sameId(r.branch, req.branchId))
  const elsewhere = new Map(records.filter(r => !sameId(r.branch, req.branchId)).map(r => [String(r.employee), r.branch]))

  const employees = await Employee.find({
    tenant: req.tenantId,
    $or: [
      { branch: req.branchId, isActive: true },
      { _id: { $in: here.map(r => r.employee) } }
    ]
  }).sort({ name: 1 }).collation({ locale: 'en', numericOrdering: true }).populate('branch', 'name').select('-dailyRate').lean()

  const byEmp = new Map(here.map(r => [String(r.employee), r]))
  res.json({
    date,
    statuses: ATTENDANCE_STATUSES,
    rows: employees.map(e => ({
      employee: e,
      reliever: !sameId(e.branch._id, req.branchId),
      // Naitala na sa ibang branch sa araw na ito
      elsewhere: elsewhere.has(String(e._id)),
      record: byEmp.get(String(e._id)) || null
    }))
  })
})

/*
| PUT /attendance  { date, entries: [{ employee, status|null, otHours, remarks }] }
| status null = burahin ang record.
*/
attendanceRouter.put('/', POS_ROLES, withBranch(), async (req, res) => {
  const date = resolveDate(req, req.body?.date)
  const entries = Array.isArray(req.body?.entries) ? req.body.entries : []
  if (!entries.length) throw badRequest('Walang ise-save.')
  if (entries.length > 300) throw badRequest('Masyadong marami.')

  const ids = entries.map(x => x.employee)
  if (!ids.every(id => mongoose.isValidObjectId(id))) throw badRequest('Invalid na empleyado.')
  const employees = await Employee.find({ tenant: req.tenantId, _id: { $in: ids } }).select('_id').lean()
  const known = new Set(employees.map(e => String(e._id)))

  let saved = 0
  let removed = 0
  for (const x of entries) {
    if (!known.has(String(x.employee))) throw badRequest('Hindi nahanap ang empleyado.')
    const key = { tenant: req.tenantId, employee: x.employee, date }
    const existing = await Attendance.findOne(key).lean()
    // Hindi pwedeng galawin ang naitala ng ibang branch
    if (existing && !sameId(existing.branch, req.branchId)) {
      if (x.status === null || x.status === undefined) continue
      throw badRequest('May attendance na ang empleyado sa ibang branch sa araw na ito.')
    }
    if (x.status === null || x.status === undefined || x.status === '') {
      if (existing) {
        await Attendance.deleteOne({ _id: existing._id })
        removed++
      }
      continue
    }
    if (!ATTENDANCE_STATUSES.includes(x.status)) throw badRequest(`Invalid na status: ${x.status}`)
    const otHours = x.status === 'OT' ? Math.min(24, Math.max(0, Number(x.otHours) || 0)) : 0
    await Attendance.findOneAndUpdate(key, {
      $set: {
        branch: req.branchId,
        status: x.status,
        otHours,
        remarks: String(x.remarks || '').trim().slice(0, 200),
        recordedBy: req.user._id
      }
    }, { upsert: true, runValidators: true })
    saved++
  }
  res.json({ saved, removed })
})

/*
| GET /attendance/summary?from&to (Owner/Manager, ?branch=all ok)
| Bilang kada status, araw ng sahod, OT hours, tantiyang sahod, at ang
| kaltas sa cash advance na naitala sa range (netPay = tantiya − kaltas).
*/
attendanceRouter.get('/summary', requireRole('Owner', 'Manager'), withBranch({ allowAll: true }), async (req, res) => {
  const to = isValidDateKey(req.query.to) ? req.query.to : toBusinessDate()
  const from = isValidDateKey(req.query.from) ? req.query.from : to.slice(0, 8) + '01'
  if (from > to) throw badRequest('Mali ang range ng petsa.')

  const records = await Attendance.find({
    tenant: req.tenantId, branch: { $in: req.branchIds }, date: { $gte: from, $lte: to }
  }).lean()
  const deductions = await EmployeeAdvance.aggregate([
    { $match: { tenant: req.tenantId, branch: { $in: req.branchIds }, source: 'Salary', date: { $gte: from, $lte: to } } },
    { $group: { _id: '$employee', amount: { $sum: '$amount' } } }
  ])
  const deducted = new Map(deductions.map(d => [String(d._id), d.amount]))
  const employees = await Employee.find({
    tenant: req.tenantId,
    $or: [{ branch: { $in: req.branchIds }, isActive: true }, { _id: { $in: [...records.map(r => r.employee), ...deductions.map(d => d._id)] } }]
  }).populate('branch', 'name').sort({ name: 1 }).collation({ locale: 'en', numericOrdering: true }).lean()

  const rows = new Map(employees.map(e => [String(e._id), {
    employee: { _id: e._id, name: e.name, code: e.code, position: e.position, branch: e.branch, dailyRate: e.dailyRate, isActive: e.isActive },
    counts: Object.fromEntries(ATTENDANCE_STATUSES.map(s => [s, 0])),
    payDays: 0,
    otHours: 0,
    days: {}
  }]))
  for (const r of records) {
    const row = rows.get(String(r.employee))
    if (!row) continue
    row.counts[r.status]++
    row.payDays += PAY_DAYS[r.status] || 0
    row.otHours += r.otHours || 0
    row.days[r.date] = r.status
  }
  const balances = await advanceBalances(req.tenantId, employees.map(e => e._id))
  const list = [...rows.entries()].map(([id, r]) => {
    const estimatedPay = round2(r.payDays * (r.employee.dailyRate || 0))
    const cut = round2(deducted.get(id) || 0)
    return { ...r, estimatedPay, deducted: cut, netPay: round2(Math.max(0, estimatedPay - cut)), advanceBalance: balances.get(id) || 0 }
  })
  res.json({
    from,
    to,
    statuses: ATTENDANCE_STATUSES,
    rows: list,
    totals: {
      payDays: list.reduce((s, r) => s + r.payDays, 0),
      otHours: list.reduce((s, r) => s + r.otHours, 0),
      estimatedPay: round2(list.reduce((s, r) => s + r.estimatedPay, 0)),
      deducted: round2(list.reduce((s, r) => s + r.deducted, 0)),
      netPay: round2(list.reduce((s, r) => s + r.netPay, 0))
    }
  })
})
