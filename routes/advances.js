import { Router } from 'express'
import mongoose from 'mongoose'
import Employee from '../models/Employee.js'
import Attendance from '../models/Attendance.js'
import CashSession from '../models/CashSession.js'
import EmployeeAdvance, { ADVANCE_SOURCES, advanceBalances } from '../models/EmployeeAdvance.js'
import { protect, requireRole, withBranch, accessibleBranchIds } from '../middleware/auth.js'
import { badRequest, notFound, forbidden, round2 } from '../utils/http.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'
import { audit } from '../utils/audit.js'

/*
| CASH ADVANCE  (/api/advances)
| Cashier: bigay at balik ng pera ngayong araw lang; hindi nakikita ang mga
| natitirang utang. Owner/Manager: lahat, pati kaltas sa sahod at pagbura.
*/
const router = Router()
router.use(protect, requireRole('Owner', 'Manager', 'Cashier'))

const isAdmin = req => ['Owner', 'Manager'].includes(req.user.role)
const peso = n => `₱${Number(n).toLocaleString('en-PH')}`

async function assertDrawerOpen (req, branch, date) {
  const s = await CashSession.findOne({ tenant: req.tenantId, branch, businessDate: date }).select('status').lean()
  if (s?.status === 'Closed') throw badRequest('Sarado na ang kaha sa araw na iyon. Ipa-reopen muna sa Manager/Owner.')
}

async function balanceOf (req, employee) {
  return (await advanceBalances(req.tenantId, [employee])).get(String(employee)) || 0
}

router.get('/', withBranch({ allowAll: true }), async (req, res) => {
  const admin = isAdmin(req)
  const today = toBusinessDate()
  const to = admin && isValidDateKey(req.query.to) ? req.query.to : today
  const from = !admin ? today : isValidDateKey(req.query.from) ? req.query.from : to.slice(0, 8) + '01'
  if (from > to) throw badRequest('Mali ang range ng petsa.')

  const scope = { tenant: req.tenantId, branch: { $in: req.branchIds } }
  const filter = { ...scope, date: { $gte: from, $lte: to } }
  if (!admin) filter.source = { $ne: 'Salary' }

  const [rows, withRecords, relievers] = await Promise.all([
    EmployeeAdvance.find(filter).sort({ date: -1, createdAt: -1 })
      .populate('employee', 'name position').populate('recordedBy', 'name username').populate('branch', 'name').lean(),
    EmployeeAdvance.distinct('employee', scope),
    Attendance.distinct('employee', { ...scope, date: today })
  ])
  // Empleyado ng branch, reliever ngayong araw, at sinumang nag-advance na rito
  const found = await Employee.find({
    tenant: req.tenantId,
    $or: [{ branch: { $in: req.branchIds } }, { _id: { $in: [...withRecords, ...relievers] } }]
  }).select('name position branch isActive').sort({ name: 1 }).collation({ locale: 'en', numericOrdering: true }).populate('branch', 'name').lean()
  const balances = await advanceBalances(req.tenantId, found.map(e => e._id))
  const employees = found
    .map(e => ({ ...e, balance: balances.get(String(e._id)) || 0 }))
    .filter(e => e.isActive || e.balance > 0)

  const sum = f => round2(rows.reduce((s, r) => s + (f(r) ? r.amount : 0), 0))
  res.json({
    from,
    to,
    rows,
    employees: admin ? employees : employees.map(({ balance, ...e }) => e),
    totals: {
      given: sum(r => r.kind === 'Advance' && r.source !== 'Old'),
      paid: sum(r => r.kind === 'Payment' && r.source === 'Store'),
      ...(admin && {
        deducted: sum(r => r.source === 'Salary'),
        outstanding: round2(employees.reduce((s, e) => s + e.balance, 0))
      })
    }
  })
})

router.post('/', withBranch(), async (req, res) => {
  const b = req.body || {}
  const admin = isAdmin(req)
  const today = toBusinessDate()

  if (!Object.hasOwn(ADVANCE_SOURCES, b.kind)) throw badRequest('Invalid na uri.')
  const source = b.source || 'Store'
  if (!ADVANCE_SOURCES[b.kind].includes(source)) throw badRequest('Invalid na pinagmulan ng pera.')
  if (!admin && ['Salary', 'Old'].includes(source)) throw forbidden('Owner o Manager lang ang pwede rito.')

  const method = source === 'Store' ? (b.method || 'Cash') : ''
  if (method && method !== 'Cash' && !req.settings.paymentMethods.includes(method)) throw badRequest('Invalid na paraan.')

  const amount = round2(b.amount)
  if (!(amount > 0)) throw badRequest('Ilagay ang tamang halaga.')

  const date = b.date || today
  if (!isValidDateKey(date)) throw badRequest('Invalid na petsa.')
  if (date > today) throw badRequest('Hindi pwede ang petsa sa hinaharap.')
  if (date !== today && !admin) throw badRequest('Ngayong araw lang ang pwede sa Cashier.')

  if (!mongoose.isValidObjectId(b.employee)) throw badRequest('Pumili ng empleyado.')
  const emp = await Employee.findOne({ _id: b.employee, tenant: req.tenantId }).lean()
  if (!emp) throw notFound('Hindi nahanap ang empleyado.')
  if (b.kind === 'Advance' && !emp.isActive) throw badRequest('Naka-deactivate na ang empleyadong ito.')

  // Gastos ng home branch ang sahod, saan man naitala ang kaltas
  let branch = req.branchId
  if (source === 'Salary') {
    branch = emp.branch
    const allowed = await accessibleBranchIds(req.user)
    if (!allowed.some(id => String(id) === String(branch))) throw forbidden('Wala kang access sa branch ng empleyadong ito.')
  }
  if (source === 'Store') await assertDrawerOpen(req, branch, date)

  const tooMuch = left => badRequest(admin
    ? `Mas malaki sa natitirang utang na ${peso(left)}.`
    : 'Mas malaki ito sa natitirang utang ng empleyado. Itanong sa Manager o Owner.')
  if (b.kind === 'Payment') {
    const left = await balanceOf(req, emp._id)
    if (!(left > 0)) throw badRequest('Walang natitirang cash advance ang empleyadong ito.')
    if (amount > left) throw tooMuch(left)
  }

  const row = await EmployeeAdvance.create({
    tenant: req.tenantId, branch, employee: emp._id, kind: b.kind, source, method, amount, date,
    remarks: String(b.remarks || '').trim().slice(0, 200), recordedBy: req.user._id
  })

  // Sabay na bayad sa dalawang device: bawiin kapag lumampas
  const balance = await balanceOf(req, emp._id)
  if (b.kind === 'Payment' && balance < 0) {
    await row.deleteOne()
    throw tooMuch(round2(balance + amount))
  }
  res.status(201).json({ ...row.toObject(), ...(admin && { balance }) })
})

router.delete('/:id', requireRole('Owner', 'Manager'), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound()
  const row = await EmployeeAdvance.findOne({
    _id: req.params.id, tenant: req.tenantId, branch: { $in: await accessibleBranchIds(req.user) }
  }).populate('employee', 'name')
  if (!row) throw notFound('Hindi nahanap ang record.')
  if (row.source === 'Store') await assertDrawerOpen(req, row.branch, row.date)
  if (row.kind === 'Advance' && await balanceOf(req, row.employee._id) < row.amount) {
    throw badRequest('May bayad o kaltas na para sa advance na ito. Burahin muna ang mga iyon.')
  }
  await row.deleteOne()
  req.branchId = row.branch // para sa audit
  const what = row.kind === 'Advance' ? 'cash advance' : row.source === 'Salary' ? 'kaltas sa sahod' : 'bayad sa cash advance'
  await audit(req, {
    action: 'advance.delete',
    subject: row.employee.name,
    summary: `Binura: ${what} ${peso(row.amount)} · ${row.date}${row.remarks ? ` · ${row.remarks}` : ''}`,
    amount: row.source !== 'Store' ? 0 : row.kind === 'Advance' ? row.amount : -row.amount
  })
  res.json({ ok: true })
})

export default router
