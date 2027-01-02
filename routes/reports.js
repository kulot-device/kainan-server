import { Router } from 'express'
import Order from '../models/Order.js'
import Expense from '../models/Expense.js'
import EmployeeAdvance, { salaryCategory } from '../models/EmployeeAdvance.js'
import Branch from '../models/Branch.js'
import Business from '../models/Business.js'
import InventoryTransaction from '../models/InventoryTransaction.js'
import CashSession from '../models/CashSession.js'
import CashMovement from '../models/CashMovement.js'
import HistoricalDay from '../models/HistoricalDay.js'
import { protect, requireRole, withBranch } from '../middleware/auth.js'
import { badRequest, round2 } from '../utils/http.js'
import { toBusinessDate, isValidDateKey, dateRange } from '../utils/dates.js'

const router = Router()
router.use(protect, requireRole('Owner', 'Manager'))

/*
|--------------------------------------------------------------------------
| GET /api/reports/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
| Header X-Branch-Id: <id> | all
|--------------------------------------------------------------------------
| Benta = mga order na Paid at hindi Void, base sa businessDate.
*/
router.get('/summary', withBranch({ allowAll: true }), async (req, res) => {
  const today = toBusinessDate()
  const from = isValidDateKey(req.query.from) ? req.query.from : today
  const to = isValidDateKey(req.query.to) ? req.query.to : from
  if (from > to) throw badRequest('Mas huli ang "mula" kaysa sa "hanggang".')
  if (dateRange(from, to).length > 366) throw badRequest('Hanggang 1 taon lang ang range.')

  const tz = process.env.APP_TIMEZONE || 'Asia/Manila'
  const base = { tenant: req.tenantId, branch: { $in: req.branchIds }, businessDate: { $gte: from, $lte: to } }
  const sold = { ...base, status: { $ne: 'Void' }, paymentStatus: 'Paid' }

  const [facet] = await Order.aggregate([
    { $match: sold },
    {
      $facet: {
        totals: [{
          $group: {
            _id: null,
            orders: { $sum: 1 },
            subtotal: { $sum: '$subtotal' },
            discounts: { $sum: '$discount.amount' },
            deliveryFees: { $sum: '$deliveryFee' },
            net: { $sum: '$total' }
          }
        }],
        byDay: [
          { $group: { _id: '$businessDate', net: { $sum: '$total' }, orders: { $sum: 1 } } },
          { $sort: { _id: 1 } }
        ],
        byBranch: [{ $group: { _id: '$branch', net: { $sum: '$total' }, orders: { $sum: 1 } } }],
        byOrderType: [{ $group: { _id: '$orderType', net: { $sum: '$total' }, orders: { $sum: 1 } } }],
        byHour: [
          { $group: { _id: { $hour: { date: '$createdAt', timezone: tz } }, net: { $sum: '$total' }, orders: { $sum: 1 } } },
          { $sort: { _id: 1 } }
        ],
        byPayment: [
          { $unwind: '$payments' },
          { $group: { _id: '$payments.method', amount: { $sum: '$payments.amount' }, count: { $sum: 1 } } },
          { $sort: { amount: -1 } }
        ],
        // Refund mula sa edit (ibinabawas sa bayad kada method)
        refunds: [
          { $unwind: '$refunds' },
          { $group: { _id: '$refunds.method', amount: { $sum: '$refunds.amount' }, count: { $sum: 1 } } }
        ],
        edited: [
          { $match: { 'edits.0': { $exists: true } } },
          { $group: { _id: null, count: { $sum: 1 } } }
        ],
        discounts: [
          { $match: { 'discount.type': { $ne: 'None' } } },
          { $group: { _id: '$discount.type', amount: { $sum: '$discount.amount' }, count: { $sum: 1 } } }
        ],
        topItems: [
          { $unwind: '$items' },
          { $group: { _id: '$items.name', quantity: { $sum: '$items.quantity' }, sales: { $sum: '$items.lineTotal' } } },
          { $sort: { quantity: -1, sales: -1 } },
          { $limit: 200 }
        ],
        // Mga araw na may live na benta kada branch (para sa historical)
        liveDays: [{ $group: { _id: { b: '$branch', d: '$businessDate' } } }]
      }
    }
  ])

  const [voids, unpaid, expenseRows, branches, costRows, cashRows, ownerMoves, ownerExpenses, advances] = await Promise.all([
    Order.aggregate([
      { $match: { ...base, status: 'Void' } },
      { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$total' } } }
    ]),
    Order.aggregate([
      { $match: { ...base, status: 'Open', paymentStatus: 'Unpaid' } },
      { $group: { _id: '$branch', count: { $sum: 1 }, amount: { $sum: '$total' } } }
    ]),
    Expense.aggregate([
      { $match: { tenant: req.tenantId, branch: { $in: req.branchIds }, date: { $gte: from, $lte: to } } },
      {
        $group: {
          _id: { category: '$category', paidFrom: '$paidFrom', date: '$date', branch: '$branch' },
          amount: { $sum: '$amount' }
        }
      }
    ]),
    Branch.find({ _id: { $in: req.branchIds } }).select('name business').lean(),
    // Food cost = halaga ng sangkap na nagamit (Sale − Void), at wastage
    InventoryTransaction.aggregate([
      {
        $match: {
          tenant: req.tenantId,
          branch: { $in: req.branchIds },
          businessDate: { $gte: from, $lte: to },
          type: { $in: ['Sale', 'Void', 'Wastage'] }
        }
      },
      { $group: { _id: { type: '$type', branch: '$branch' }, cost: { $sum: '$totalCost' } } }
    ]),
    // Sobra/kulang sa kaha (mula sa pagsasara)
    CashSession.aggregate([
      { $match: { tenant: req.tenantId, branch: { $in: req.branchIds }, businessDate: { $gte: from, $lte: to }, status: 'Closed' } },
      {
        $group: {
          _id: null,
          variance: { $sum: '$closing.variance' },
          short: { $sum: { $cond: [{ $lt: ['$closing.variance', 0] }, 1, 0] } },
          closed: { $sum: 1 }
        }
      }
    ]),
    // Pera ng may-ari: inilagay / kinuha, at mga gastos na siya ang nagbayad
    CashMovement.find({ tenant: req.tenantId, branch: { $in: req.branchIds }, businessDate: { $gte: from, $lte: to }, owner: true })
      .select('businessDate direction method amount reason branch').lean(),
    Expense.find({ tenant: req.tenantId, branch: { $in: req.branchIds }, date: { $gte: from, $lte: to }, paidFrom: 'Owner' })
      .select('date description amount branch').lean(),
    EmployeeAdvance.find({ tenant: req.tenantId, branch: { $in: req.branchIds }, date: { $gte: from, $lte: to } })
      .select('date kind source amount branch employee').populate('employee', 'name').lean()
  ])

  let foodCost = 0
  let wastage = 0
  const costByBranch = {}
  for (const r of costRows) {
    const sign = r._id.type === 'Void' ? -1 : 1
    if (r._id.type === 'Wastage') wastage += r.cost
    else foodCost += sign * r.cost
    if (r._id.type !== 'Wastage') {
      const bk = String(r._id.branch)
      costByBranch[bk] = (costByBranch[bk] || 0) + sign * r.cost
    }
  }

  const t = facet.totals[0] || { orders: 0, subtotal: 0, discounts: 0, deliveryFees: 0, net: 0 }

  /*
  | HISTORICAL (na-import): isama lang sa mga araw ng branch na walang
  | live na benta o gastos.
  */
  const liveKeys = new Set([
    ...facet.liveDays.map(r => `${r._id.b}|${r._id.d}`),
    ...expenseRows.map(r => `${r._id.branch}|${r._id.date}`)
  ])
  const histDocs = (await HistoricalDay.find({
    tenant: req.tenantId, branch: { $in: req.branchIds }, date: { $gte: from, $lte: to }
  }).lean()).filter(h => !liveKeys.has(`${h.branch}|${h.date}`))

  const historical = { days: histDocs.length, sales: 0, expenses: 0 }
  const upsertRow = (list, id, add) => {
    const row = list.find(x => String(x._id) === String(id))
    if (row) for (const [k, v] of Object.entries(add)) row[k] = (row[k] || 0) + v
    else list.push({ _id: id, ...add })
  }
  for (const h of histDocs) {
    if (h.sales !== null && h.sales !== undefined) {
      historical.sales += h.sales
      t.orders += h.orders || 0
      t.net += h.sales
      t.subtotal += h.sales + (h.discounts || 0)
      t.discounts += h.discounts || 0
      upsertRow(facet.byDay, h.date, { net: h.sales, orders: h.orders || 0 })
      upsertRow(facet.byBranch, h.branch, { net: h.sales, orders: h.orders || 0 })
      for (const o of h.byOrderType || []) upsertRow(facet.byOrderType, o.orderType, { net: o.sales, orders: o.orders })
    }
    for (const i of h.items || []) upsertRow(facet.topItems, i.name, { quantity: i.quantity, sales: i.sales })
    for (const e of h.expenses || []) {
      historical.expenses += e.amount
      // paidFrom 'Imported': hindi kasama sa inaasahang cash sa kaha
      expenseRows.push({ _id: { category: e.category, paidFrom: 'Imported', date: h.date, branch: h.branch }, amount: e.amount })
    }
  }

  // Cash advance: utang ang ibinigay (hindi gastos); nagiging gastos na sahod kapag ikinaltas.
  // Pagkatapos ng historical, para hindi matakpan ng kaltas ang na-import na araw.
  const salary = salaryCategory(req.settings)
  for (const a of advances) {
    if (a.source === 'Salary') expenseRows.push({ _id: { category: salary, paidFrom: 'Advance', date: a.date, branch: a.branch }, amount: a.amount })
  }
  const advanceSum = f => round2(advances.reduce((s, a) => s + (f(a) ? a.amount : 0), 0))

  historical.sales = round2(historical.sales)
  historical.expenses = round2(historical.expenses)
  facet.topItems.sort((a, b) => b.quantity - a.quantity || b.sales - a.sales)
  facet.topItems = facet.topItems.slice(0, 15)
  const branchBy = new Map(branches.map(b => [String(b._id), b]))
  const branchName = new Map(branches.map(b => [String(b._id), b.name]))

  // Expenses
  const expByCat = {}
  const expByDay = {}
  const expByBranch = {}
  let expTotal = 0
  let expStore = 0
  for (const r of expenseRows) {
    expTotal += r.amount
    if (r._id.paidFrom === 'Store') expStore += r.amount
    expByCat[r._id.category] = (expByCat[r._id.category] || 0) + r.amount
    expByDay[r._id.date] = (expByDay[r._id.date] || 0) + r.amount
    const bk = String(r._id.branch)
    expByBranch[bk] = (expByBranch[bk] || 0) + r.amount
  }

  // Daily series (kasama ang mga araw na walang benta)
  const salesByDay = new Map(facet.byDay.map(d => [d._id, d]))
  const days = dateRange(from, to).map(date => ({
    date,
    net: round2(salesByDay.get(date)?.net || 0),
    orders: salesByDay.get(date)?.orders || 0,
    expenses: round2(expByDay[date] || 0)
  }))

  // Net kada payment method = bayad − refund
  const refundBy = new Map(facet.refunds.map(r => [r._id, r.amount]))
  for (const p of facet.byPayment) p.amount -= refundBy.get(p._id) || 0
  for (const [method, amount] of refundBy) {
    if (!facet.byPayment.some(p => p._id === method)) facet.byPayment.push({ _id: method, amount: -amount, count: 0 })
  }
  const cashIn = facet.byPayment.find(p => p._id === 'Cash')?.amount || 0

  const ownerRecords = [
    ...ownerMoves.map(m => ({ kind: m.direction === 'IN' ? 'in' : 'out', date: m.businessDate, label: m.reason, method: m.method, amount: m.amount, branch: branchName.get(String(m.branch)) })),
    ...ownerExpenses.map(e => ({ kind: 'expense', date: e.date, label: e.description, method: '', amount: e.amount, branch: branchName.get(String(e.branch)) })),
    ...advances.filter(a => a.source === 'Owner').map(a => ({ kind: 'in', date: a.date, label: `Cash advance ni ${a.employee?.name || '—'}`, method: '', amount: a.amount, branch: branchName.get(String(a.branch)) }))
  ].sort((a, b) => b.date.localeCompare(a.date))
  const ownerSum = kind => round2(ownerRecords.reduce((s, r) => s + (r.kind === kind ? r.amount : 0), 0))
  const owner = { expenses: ownerSum('expense'), in: ownerSum('in'), out: ownerSum('out') }
  // + = mas marami ang inilabas ng may-ari; − = mas marami ang nakuha niya
  owner.net = round2(owner.expenses + owner.in - owner.out)
  owner.count = ownerRecords.length
  owner.records = ownerRecords.slice(0, 300)

  const byBranch = req.branchIds.map(id => {
    const k = String(id)
    const s = facet.byBranch.find(b => String(b._id) === k)
    const exp = expByBranch[k] || 0
    return {
      branchId: id,
      business: branchBy.get(k)?.business || null,
      name: branchName.get(k) || '—',
      net: round2(s?.net || 0),
      orders: s?.orders || 0,
      expenses: round2(exp),
      foodCost: round2(Math.max(0, costByBranch[k] || 0)),
      unpaid: round2(unpaid.find(u => String(u._id) === k)?.amount || 0),
      profit: round2((s?.net || 0) - exp)
    }
  }).sort((a, b) => b.net - a.net)

  // Pinagsamang bilang kada negosyo (may laman lang kapag higit sa isa ang saklaw)
  const shops = await Business.find({ tenant: req.tenantId }).select('name businessType').lean()
  const byBusiness = [{ _id: null, name: req.tenant.name, businessType: req.tenant.businessType }, ...shops].map(biz => {
    const rows = byBranch.filter(b => String(b.business) === String(biz._id))
    const sum = f => round2(rows.reduce((s, b) => s + b[f], 0))
    const net = sum('net')
    return {
      businessId: biz._id, name: biz.name, businessType: biz.businessType, branches: rows.length,
      net, orders: sum('orders'), expenses: sum('expenses'), foodCost: sum('foodCost'), unpaid: sum('unpaid'), profit: sum('profit'),
      share: t.net ? round2(net / t.net * 100) : 0
    }
  }).filter(b => b.branches).sort((a, b) => b.net - a.net)

  res.json({
    from,
    to,
    branch: req.branchId ? branchName.get(String(req.branchId)) : 'Lahat ng Branch',
    sales: {
      orders: t.orders,
      subtotal: round2(t.subtotal),
      discounts: round2(t.discounts),
      deliveryFees: round2(t.deliveryFees),
      net: round2(t.net),
      averageTicket: t.orders ? round2(t.net / t.orders) : 0
    },
    expenses: {
      total: round2(expTotal),
      fromStore: round2(expStore),
      byCategory: Object.entries(expByCat).map(([category, amount]) => ({ category, amount: round2(amount) }))
        .sort((a, b) => b.amount - a.amount)
    },
    profit: round2(t.net - expTotal),
    owner,
    advances: {
      given: advanceSum(a => a.kind === 'Advance' && a.source !== 'Old'),
      deducted: advanceSum(a => a.source === 'Salary'),
      paid: advanceSum(a => a.kind === 'Payment' && a.source === 'Store')
    },
    // Galing sa inventory recipes (0 kapag walang recipe)
    foodCost: round2(Math.max(0, foodCost)),
    wastage: round2(wastage),
    grossProfit: round2(t.net - Math.max(0, foodCost)),
    foodCostPercent: t.net ? round2((Math.max(0, foodCost) / t.net) * 100) : 0,
    // Inaasahang cash sa kaha = cash sales - expenses na galing sa kaha
    expectedCash: round2(cashIn - expStore),
    cash: {
      variance: round2(cashRows[0]?.variance || 0),
      closedDays: cashRows[0]?.closed || 0,
      shortDays: cashRows[0]?.short || 0
    },
    voids: { count: voids[0]?.count || 0, amount: round2(voids[0]?.amount || 0) },
    historical,
    edited: { count: facet.edited[0]?.count || 0, refunds: round2(facet.refunds.reduce((s, r) => s + r.amount, 0)) },
    unpaid: { count: unpaid.reduce((s, u) => s + u.count, 0), amount: round2(unpaid.reduce((s, u) => s + u.amount, 0)) },
    byPayment: facet.byPayment.map(p => ({ method: p._id, amount: round2(p.amount), count: p.count })),
    byOrderType: facet.byOrderType.map(p => ({ orderType: p._id, net: round2(p.net), orders: p.orders })),
    byHour: facet.byHour.map(h => ({ hour: h._id, net: round2(h.net), orders: h.orders })),
    discounts: facet.discounts.map(d => ({ type: d._id, amount: round2(d.amount), count: d.count })),
    topItems: facet.topItems.map(i => ({ name: i._id, quantity: i.quantity, sales: round2(i.sales) })),
    byBranch,
    byBusiness: byBusiness.length > 1 ? byBusiness : [],
    days
  })
})

export default router
