import { Router } from 'express'
import HistoricalDay from '../models/HistoricalDay.js'
import Order from '../models/Order.js'
import Expense from '../models/Expense.js'
import { protect, requireRole, withBranch } from '../middleware/auth.js'
import { badRequest, round2 } from '../utils/http.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'

const router = Router()
router.use(protect, requireRole('Owner'))

const MAX_DAYS = 1100
const num = (v, field, date) => {
  if (v === undefined || v === null || v === '') return 0
  const n = Number(String(v).replace(/[₱,\s]/g, ''))
  if (!Number.isFinite(n) || n < 0) throw badRequest(`${date}: invalid na ${field} (${v}).`)
  return round2(n)
}
const text = (v, max = 80) => String(v ?? '').trim().slice(0, max)

// Mga petsang may live na benta o gastos (hindi papalitan ng import)
export async function liveDates (tenant, branches, dates) {
  const [orders, expenses] = await Promise.all([
    Order.aggregate([
      { $match: { tenant, branch: { $in: branches }, businessDate: { $in: dates }, status: { $ne: 'Void' } } },
      { $group: { _id: { b: '$branch', d: '$businessDate' } } }
    ]),
    Expense.aggregate([
      { $match: { tenant, branch: { $in: branches }, date: { $in: dates } } },
      { $group: { _id: { b: '$branch', d: '$date' } } }
    ])
  ])
  return new Set([...orders, ...expenses].map(r => `${r._id.b}|${r._id.d}`))
}

/*
| Linisin ang isang araw mula sa client. Bawat seksyon ay opsyonal:
| `sales` (buod), `expenses` (listahan), `items` (benta kada item).
*/
function cleanDay (raw, orderTypes) {
  const date = String(raw?.date || '').trim()
  if (!isValidDateKey(date)) throw badRequest(`Invalid na petsa: "${raw?.date ?? ''}" (gamitin ang YYYY-MM-DD).`)
  if (date > toBusinessDate()) throw badRequest(`${date}: hindi pwede ang petsa sa hinaharap.`)
  const out = { date, sections: [] }

  if (raw.sales !== undefined && raw.sales !== null && raw.sales !== '') {
    out.sales = num(raw.sales, 'sales', date)
    out.orders = Math.round(num(raw.orders, 'bilang ng orders', date))
    out.discounts = num(raw.discounts, 'discount', date)
    out.byOrderType = (Array.isArray(raw.byOrderType) ? raw.byOrderType : [])
      .filter(x => orderTypes.includes(x?.orderType))
      .map(x => ({ orderType: x.orderType, sales: num(x.sales, `${x.orderType} sales`, date), orders: Math.round(num(x.orders, `${x.orderType} orders`, date)) }))
      .filter(x => x.sales || x.orders)
    out.sections.push('sales')
  }
  if (Array.isArray(raw.expenses)) {
    if (raw.expenses.length > 200) throw badRequest(`${date}: masyadong maraming gastos sa isang araw.`)
    out.expenses = raw.expenses
      .map(e => ({ category: text(e.category, 40) || 'Iba pa', description: text(e.description, 120), amount: num(e.amount, 'gastos', date) }))
      .filter(e => e.amount > 0)
    out.sections.push('expenses')
  }
  if (Array.isArray(raw.items)) {
    if (raw.items.length > 500) throw badRequest(`${date}: masyadong maraming items sa isang araw.`)
    const merged = new Map()
    for (const i of raw.items) {
      const name = text(i.name)
      if (!name) continue
      const m = merged.get(name.toLowerCase()) || { name, quantity: 0, sales: 0 }
      m.quantity += num(i.quantity, `dami ng ${name}`, date)
      m.sales = round2(m.sales + num(i.sales, `benta ng ${name}`, date))
      merged.set(name.toLowerCase(), m)
    }
    out.items = [...merged.values()]
    out.sections.push('items')
  }
  if (!out.sections.length) throw badRequest(`${date}: walang laman na data.`)
  return out
}

/*
| POST /history/import  { days: [...], source, dryRun }
| Ini-upsert kada araw ng branch; pinapalitan lang ang mga seksyong kasama.
| Nilalaktawan ang mga araw na may live na data na.
*/
router.post('/import', withBranch(), async (req, res) => {
  const rawDays = req.body?.days
  if (!Array.isArray(rawDays) || !rawDays.length) throw badRequest('Walang data na ii-import.')
  if (rawDays.length > MAX_DAYS) throw badRequest(`Hanggang ${MAX_DAYS} araw lang kada import.`)

  // Pagsamahin ang parehong petsa (hal. galing sa magkaibang file)
  const byDate = new Map()
  for (const raw of rawDays) {
    const d = cleanDay(raw, req.tenant.settings.orderTypes)
    const prev = byDate.get(d.date)
    if (!prev) { byDate.set(d.date, d); continue }
    for (const s of d.sections) {
      if (s === 'sales') Object.assign(prev, { sales: d.sales, orders: d.orders, discounts: d.discounts, byOrderType: d.byOrderType })
      else prev[s] = [...(prev[s] || []), ...d[s]]
      if (!prev.sections.includes(s)) prev.sections.push(s)
    }
  }

  const dates = [...byDate.keys()].sort()
  const live = await liveDates(req.tenantId, [req.branchId], dates)
  const skipped = dates.filter(d => live.has(`${req.branchId}|${d}`))
  const existing = new Set((await HistoricalDay.find({ tenant: req.tenantId, branch: req.branchId, date: { $in: dates } }).select('date').lean()).map(h => h.date))
  const toWrite = dates.filter(d => !skipped.includes(d))

  const summary = {
    days: toWrite.length,
    newDays: toWrite.filter(d => !existing.has(d)).length,
    replacedDays: toWrite.filter(d => existing.has(d)).length,
    skipped,
    from: dates[0],
    to: dates[dates.length - 1],
    sales: round2(toWrite.reduce((s, d) => s + (byDate.get(d).sales || 0), 0)),
    expenses: round2(toWrite.reduce((s, d) => s + (byDate.get(d).expenses || []).reduce((a, e) => a + e.amount, 0), 0)),
    itemRows: toWrite.reduce((s, d) => s + (byDate.get(d).items || []).length, 0)
  }
  if (req.body?.dryRun) return res.json({ dryRun: true, ...summary })

  const source = text(req.body?.source, 120)
  const ops = toWrite.map(date => {
    const d = byDate.get(date)
    const $set = { source, importedBy: req.user._id }
    if (d.sections.includes('sales')) Object.assign($set, { sales: d.sales, orders: d.orders, discounts: d.discounts, byOrderType: d.byOrderType })
    if (d.sections.includes('expenses')) $set.expenses = d.expenses
    if (d.sections.includes('items')) $set.items = d.items
    return {
      updateOne: {
        filter: { tenant: req.tenantId, branch: req.branchId, date },
        update: { $set, $setOnInsert: { tenant: req.tenantId, branch: req.branchId, date } },
        upsert: true
      }
    }
  })
  if (ops.length) await HistoricalDay.bulkWrite(ops, { ordered: false })
  res.json(summary)
})

// GET /history?from&to — listahan ng na-import na araw ng branch
router.get('/', withBranch(), async (req, res) => {
  const filter = { tenant: req.tenantId, branch: req.branchId }
  if (isValidDateKey(req.query.from) || isValidDateKey(req.query.to)) {
    filter.date = {}
    if (isValidDateKey(req.query.from)) filter.date.$gte = req.query.from
    if (isValidDateKey(req.query.to)) filter.date.$lte = req.query.to
  }
  const days = await HistoricalDay.find(filter).sort({ date: -1 }).limit(1200).lean()
  const live = await liveDates(req.tenantId, [req.branchId], days.map(d => d.date))
  res.json(days.map(d => ({
    _id: d._id,
    date: d.date,
    sales: d.sales,
    orders: d.orders,
    discounts: d.discounts,
    expenses: round2(d.expenses.reduce((s, e) => s + e.amount, 0)),
    expenseCount: d.expenses.length,
    itemCount: d.items.length,
    source: d.source,
    // May live data na: hindi na isinasama sa Reports
    overridden: live.has(`${req.branchId}|${d.date}`)
  })))
})

// DELETE /history { from, to } — burahin ang na-import sa range
router.delete('/', withBranch(), async (req, res) => {
  const { from, to } = req.body || {}
  if (!isValidDateKey(from) || !isValidDateKey(to) || from > to) throw badRequest('Pumili ng tamang range ng petsa.')
  const r = await HistoricalDay.deleteMany({ tenant: req.tenantId, branch: req.branchId, date: { $gte: from, $lte: to } })
  res.json({ deleted: r.deletedCount })
})

export default router
