import { Router } from 'express'
import crypto from 'node:crypto'
import mongoose from 'mongoose'
import CashSession from '../models/CashSession.js'
import CashMovement from '../models/CashMovement.js'
import Order from '../models/Order.js'
import Expense from '../models/Expense.js'
import EmployeeAdvance from '../models/EmployeeAdvance.js'
import { protect, requireRole, withBranch } from '../middleware/auth.js'
import { badRequest, notFound, round2, HttpError } from '../utils/http.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'
import { audit } from '../utils/audit.js'

const router = Router()
router.use(protect)

const CASH_ROLES = requireRole('Owner', 'Manager', 'Cashier')
const ADMIN = requireRole('Owner', 'Manager')
const isAdmin = req => ['Owner', 'Manager'].includes(req.user.role)

export const DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1, 0.25]
const MAX_COUNTS = 50 // kada araw

// Cashier: ngayong araw lang. Admin: kahit anong petsa.
function resolveDate (req, raw) {
  const today = toBusinessDate()
  if (!raw) return today
  if (!isValidDateKey(raw)) throw badRequest('Invalid na petsa.')
  if (raw > today) throw badRequest('Hindi pwede ang petsa sa hinaharap.')
  if (raw !== today && !isAdmin(req)) throw badRequest('Ngayong araw lang ang pwede sa Cashier.')
  return raw
}

const money = v => {
  const n = round2(v)
  if (!(n > 0)) throw badRequest('Ilagay ang tamang halaga.')
  return n
}

/*
|--------------------------------------------------------------------------
| computeLedger: kuwenta ng kaha para sa isang branch at araw (cash-basis)
|--------------------------------------------------------------------------
| Inaasahang cash = opening + cash sales + cash in + bayad sa cash advance
|                   − refunds (void ng bayad na order) − gastos mula kaha
|                   − cash out / payout − cash advance
| Hiwalay ang e-wallet (GCash, Maya...) dahil wala ito sa pisikal na kaha.
*/
export async function computeLedger ({ tenant, branch, date }) {
  const [session, paymentRows, voided, expenses, movements, refundRows, advances] = await Promise.all([
    CashSession.findOne({ tenant, branch, businessDate: date })
      .populate('openedBy', 'name username').populate('closing.closedBy', 'name username').populate('counts.countedBy', 'name username').lean(),
    Order.aggregate([
      { $match: { tenant, branch, 'payments.businessDate': date } },
      { $unwind: '$payments' },
      { $match: { 'payments.businessDate': date } },
      {
        $project: {
          orderNumber: 1,
          method: '$payments.method',
          amount: '$payments.amount',
          tendered: '$payments.tendered',
          change: '$payments.change',
          paidAt: '$payments.paidAt'
        }
      }
    ]),
    Order.find({ tenant, branch, voidBusinessDate: date, paymentStatus: 'Paid' })
      .select('orderNumber payments refunds voidedAt voidReason').lean(),
    Expense.find({ tenant, branch, date, paidFrom: 'Store' }).select('description category amount createdAt').lean(),
    CashMovement.find({ tenant, branch, businessDate: date }).populate('performedBy', 'name username').lean(),
    // Refund mula sa pag-edit ng bayad na order
    Order.aggregate([
      { $match: { tenant, branch, 'refunds.businessDate': date } },
      { $unwind: '$refunds' },
      { $match: { 'refunds.businessDate': date } },
      { $project: { orderNumber: 1, method: '$refunds.method', amount: '$refunds.amount', reason: '$refunds.reason', at: '$refunds.refundedAt' } }
    ]),
    EmployeeAdvance.find({ tenant, branch, date, source: 'Store' }).populate('employee', 'name').populate('recordedBy', 'name username').lean()
  ])

  const timeline = []
  const wallets = {}
  const wallet = m => (wallets[m] ||= { method: m, received: 0, refunds: 0, in: 0, out: 0 })

  let cashSales = 0
  for (const p of paymentRows) {
    if (p.method === 'Cash') cashSales += p.amount
    else wallet(p.method).received += p.amount
    timeline.push({
      at: p.paidAt, kind: 'Sale', direction: 'IN', method: p.method, amount: p.amount,
      label: `Order #${p.orderNumber}`, ref: p._id
    })
  }

  let refunds = 0
  // Void: ibinabalik ang net na bayad kada method (bayad − naunang refund)
  for (const o of voided) {
    const net = {}
    for (const p of o.payments) net[p.method] = (net[p.method] || 0) + p.amount
    for (const r of o.refunds || []) net[r.method] = (net[r.method] || 0) - r.amount
    // Kung ang refund ay sa ibang method (negative), ibawas sa iba — Cash muna
    let deficit = Object.values(net).filter(v => v < 0).reduce((s, v) => s - v, 0)
    const methods = Object.keys(net).sort((a, b) => (a === 'Cash' ? -1 : b === 'Cash' ? 1 : 0))
    for (const m of methods) {
      if (net[m] < 0) { net[m] = 0; continue }
      const take = Math.min(net[m], deficit)
      net[m] -= take
      deficit -= take
    }
    for (const [method, raw] of Object.entries(net)) {
      const amount = round2(raw)
      if (!(amount > 0)) continue
      if (method === 'Cash') refunds += amount
      else wallet(method).refunds += amount
      timeline.push({
        at: o.voidedAt, kind: 'Refund', direction: 'OUT', method, amount,
        label: `Void Order #${o.orderNumber}`, note: o.voidReason, ref: o._id
      })
    }
  }
  for (const r of refundRows) {
    if (r.method === 'Cash') refunds += r.amount
    else wallet(r.method).refunds += r.amount
    timeline.push({
      at: r.at, kind: 'Refund', direction: 'OUT', method: r.method, amount: r.amount,
      label: `Edit Order #${r.orderNumber}`, note: r.reason, ref: r._id
    })
  }

  let expenseTotal = 0
  for (const e of expenses) {
    expenseTotal += e.amount
    timeline.push({
      at: e.createdAt, kind: 'Expense', direction: 'OUT', method: 'Cash', amount: e.amount,
      label: e.description, note: e.category, ref: e._id
    })
  }

  let cashIn = 0
  let cashOut = 0
  // Bahagi ng cashIn / cashOut na sa may-ari
  let ownerIn = 0
  let ownerOut = 0
  for (const m of movements) {
    if (m.method === 'Cash') {
      if (m.direction === 'IN') cashIn += m.amount
      else cashOut += m.amount
      if (m.owner && m.direction === 'IN') ownerIn += m.amount
      if (m.owner && m.direction === 'OUT') ownerOut += m.amount
    } else {
      wallet(m.method)[m.direction === 'IN' ? 'in' : 'out'] += m.amount
    }
    timeline.push({
      at: m.createdAt, kind: m.type, direction: m.direction, method: m.method, amount: m.amount,
      label: m.reason || m.type, by: m.performedBy?.name || m.performedBy?.username,
      ref: m._id, movementId: m._id, owner: !!m.owner, exchangeGroup: m.exchangeGroup || undefined
    })
  }

  // Cash advance: ibinigay (OUT) at ibinalik (IN) ng empleyado
  let advanceOut = 0
  let advanceIn = 0
  for (const a of advances) {
    const given = a.kind === 'Advance'
    if (a.method === 'Cash') {
      if (given) advanceOut += a.amount
      else advanceIn += a.amount
    } else {
      wallet(a.method)[given ? 'out' : 'in'] += a.amount
    }
    timeline.push({
      at: a.createdAt, kind: given ? 'Advance' : 'Advance Payment', direction: given ? 'OUT' : 'IN', method: a.method, amount: a.amount,
      label: a.employee?.name || '—', note: a.remarks, by: a.recordedBy?.name || a.recordedBy?.username, ref: a._id, advanceId: a._id
    })
  }

  timeline.sort((a, b) => new Date(b.at) - new Date(a.at))

  const opening = session?.openingCash || 0
  const expected = round2(opening + cashSales + cashIn + advanceIn - refunds - expenseTotal - cashOut - advanceOut)

  return {
    date,
    session,
    summary: {
      opening: round2(opening),
      cashSales: round2(cashSales),
      cashIn: round2(cashIn),
      refunds: round2(refunds),
      expenses: round2(expenseTotal),
      cashOut: round2(cashOut),
      advanceOut: round2(advanceOut),
      advanceIn: round2(advanceIn),
      ownerIn: round2(ownerIn),
      ownerOut: round2(ownerOut),
      expected
    },
    wallets: Object.values(wallets).map(w => ({
      ...w,
      received: round2(w.received),
      refunds: round2(w.refunds),
      in: round2(w.in),
      out: round2(w.out),
      net: round2(w.received - w.refunds + w.in - w.out)
    })),
    timeline
  }
}

/* ------------------------------------------------------------------ */
/* LEDGER                                                               */
/* ------------------------------------------------------------------ */

router.get('/ledger', CASH_ROLES, withBranch(), async (req, res) => {
  const date = resolveDate(req, req.query.date)
  const ledger = await computeLedger({ tenant: req.tenantId, branch: req.branchId, date })

  // Mungkahing opening: huling binilang na cash bago ang araw na ito
  const prev = await CashSession.findOne({
    tenant: req.tenantId, branch: req.branchId, businessDate: { $lt: date }, status: 'Closed'
  }).sort({ businessDate: -1 }).lean()
  ledger.suggestedOpening = prev?.closing?.countedCash ?? null

  // May nagbago ba pagkatapos isara?
  const c = ledger.session?.closing
  if (ledger.session?.status === 'Closed' && c?.expectedCash !== null) {
    ledger.changedSinceClose = round2(ledger.summary.expected - c.expectedCash) !== 0
    ledger.currentVariance = round2(c.countedCash - ledger.summary.expected)
  }

  if (isBlind(req, ledger.session)) {
    ledger.blind = true
    if (ledger.session) ledger.session.counts = hideResult(ledger.session.counts)
    ledger.summary = { opening: ledger.summary.opening }
    ledger.wallets = []
    ledger.timeline = ledger.timeline.filter(t => t.movementId || t.advanceId)
  }

  ledger.denominations = DENOMINATIONS
  res.json(ledger)
})

router.get('/sessions', ADMIN, withBranch(), async (req, res) => {
  const to = isValidDateKey(req.query.to) ? req.query.to : toBusinessDate()
  const from = isValidDateKey(req.query.from) ? req.query.from : to.slice(0, 8) + '01'
  res.json(await CashSession.find({
    tenant: req.tenantId, branch: req.branchId, businessDate: { $gte: from, $lte: to }
  }).sort({ businessDate: -1 })
    .populate('openedBy', 'name username').populate('closing.closedBy', 'name username').lean())
})

/* ------------------------------------------------------------------ */
/* OPEN / OPENING CASH                                                  */
/* ------------------------------------------------------------------ */

router.post('/open', CASH_ROLES, withBranch(), async (req, res) => {
  const date = resolveDate(req, req.body?.date)
  const openingCash = round2(req.body?.openingCash ?? 0)
  if (!(openingCash >= 0)) throw badRequest('Invalid na opening cash.')
  try {
    const s = await CashSession.create({
      tenant: req.tenantId, branch: req.branchId, businessDate: date, openingCash,
      openedBy: req.user._id, remarks: String(req.body?.remarks || '').slice(0, 200)
    })
    res.status(201).json(s)
  } catch (e) {
    if (e.code === 11000) throw new HttpError(409, 'Bukas na ang kaha para sa araw na ito.')
    throw e
  }
})

router.put('/opening', CASH_ROLES, withBranch(), async (req, res) => {
  const date = resolveDate(req, req.body?.date)
  const s = await CashSession.findOne({ tenant: req.tenantId, branch: req.branchId, businessDate: date })
  if (!s) throw notFound('Hindi pa bukas ang kaha para sa araw na ito.')
  if (s.status === 'Closed' && !isAdmin(req)) throw badRequest('Sarado na ang kaha.')
  const openingCash = round2(req.body?.openingCash)
  if (!(openingCash >= 0)) throw badRequest('Invalid na opening cash.')
  if (openingCash !== s.openingCash) {
    await audit(req, {
      action: 'cash.opening',
      subject: `Kaha ${date}`,
      summary: `Opening cash ₱${s.openingCash} → ₱${openingCash}${s.status === 'Closed' ? ' (sarado na)' : ''}`,
      reason: String(req.body?.remarks || ''),
      amount: round2(openingCash - s.openingCash)
    })
  }
  s.openingCash = openingCash
  if (req.body?.remarks !== undefined) s.remarks = String(req.body.remarks).slice(0, 200)
  await s.save()
  res.json({ ...s.toObject(), ...(isBlind(req, s) && { counts: hideResult(s.counts) }) })
})

/* ------------------------------------------------------------------ */
/* MOVEMENTS (ngayong araw lang)                                        */
/* ------------------------------------------------------------------ */

async function assertTodayOpen (req) {
  const today = toBusinessDate()
  const s = await CashSession.findOne({ tenant: req.tenantId, branch: req.branchId, businessDate: today }).lean()
  if (s?.status === 'Closed') throw badRequest('Sarado na ang kaha ngayong araw. Ipa-reopen muna sa Manager/Owner.')
  return today
}

router.post('/movements', CASH_ROLES, withBranch(), async (req, res) => {
  const b = req.body || {}
  if (!['Cash In', 'Cash Out', 'Payout'].includes(b.type)) throw badRequest('Invalid na uri.')
  // Pera ng may-ari: opsyonal ang dahilan, at pwedeng sa e-wallet
  const owner = b.owner === true
  if (owner && b.type === 'Payout') throw badRequest('Cash In o Cash Out lang ang pwede sa pera ng may-ari.')
  const method = owner && b.method ? b.method : 'Cash'
  if (method !== 'Cash' && !req.settings.paymentMethods.includes(method)) throw badRequest('Invalid na paraan.')
  const reason = String(b.reason || '').trim() || (owner ? (b.type === 'Cash In' ? 'Inilagay ng may-ari' : 'Kinuha ng may-ari') : '')
  if (reason.length < 3) throw badRequest('Ilagay ang dahilan o detalye.')
  const businessDate = await assertTodayOpen(req)
  const m = await CashMovement.create({
    tenant: req.tenantId,
    branch: req.branchId,
    businessDate,
    type: b.type,
    direction: b.type === 'Cash In' ? 'IN' : 'OUT',
    method,
    owner,
    amount: money(b.amount),
    reason: reason.slice(0, 200),
    performedBy: req.user._id
  })
  res.status(201).json(m)
})

/*
| Palitan ng cash ↔ e-wallet (hal. empleyadong nagpa-cash out sa GCash):
|  CashToWallet: lumabas ang cash sa kaha, pumasok sa GCash ng tindahan
|  WalletToCash: pumasok ang cash sa kaha, lumabas sa GCash ng tindahan
*/
router.post('/exchange', CASH_ROLES, withBranch(), async (req, res) => {
  const b = req.body || {}
  const methods = req.settings.paymentMethods.filter(m => m !== 'Cash')
  if (!methods.includes(b.method)) throw badRequest('Pumili ng e-wallet (hal. GCash).')
  if (!['CashToWallet', 'WalletToCash'].includes(b.direction)) throw badRequest('Invalid na direksyon.')
  const amount = money(b.amount)
  const businessDate = await assertTodayOpen(req)
  const exchangeGroup = crypto.randomUUID()
  const cashOut = b.direction === 'CashToWallet'
  const reason = String(b.reason || '').trim().slice(0, 200) ||
    (cashOut ? `Cash → ${b.method}` : `${b.method} → Cash`)
  const base = { tenant: req.tenantId, branch: req.branchId, businessDate, type: 'Exchange', amount, reason, exchangeGroup, performedBy: req.user._id }
  const docs = await CashMovement.insertMany([
    { ...base, method: 'Cash', direction: cashOut ? 'OUT' : 'IN' },
    { ...base, method: b.method, direction: cashOut ? 'IN' : 'OUT' }
  ])
  res.status(201).json(docs)
})

// Markahan (o alisin ang marka) bilang pera ng may-ari. Hindi nagbabago ang
// halaga sa kaha, kaya pwede kahit sarado na (hal. mga lumang "Remit sa owner").
router.patch('/movements/:id', ADMIN, withBranch(), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound()
  if (typeof req.body?.owner !== 'boolean') throw badRequest('Invalid na marka.')
  const m = await CashMovement.findOne({ _id: req.params.id, tenant: req.tenantId, branch: req.branchId })
  if (!m) throw notFound('Hindi nahanap ang record.')
  if (!['Cash In', 'Cash Out'].includes(m.type)) throw badRequest('Cash In o Cash Out lang ang pwedeng markahan.')
  if (m.owner !== req.body.owner) {
    m.owner = req.body.owner
    await m.save()
    await audit(req, {
      action: 'cash.movement.owner',
      subject: `Kaha ${m.businessDate}`,
      summary: `${m.owner ? 'Minarkahang' : 'Inalis ang marka na'} pera ng may-ari: ${m.type} ${m.method} ₱${m.amount} · ${m.reason}`,
      amount: 0
    })
  }
  res.json(m)
})

router.delete('/movements/:id', ADMIN, withBranch(), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound()
  const m = await CashMovement.findOne({ _id: req.params.id, tenant: req.tenantId, branch: req.branchId })
  if (!m) throw notFound('Hindi nahanap ang record.')
  const s = await CashSession.findOne({ tenant: req.tenantId, branch: req.branchId, businessDate: m.businessDate }).lean()
  if (s?.status === 'Closed') throw badRequest('Sarado na ang kaha sa araw na iyon. I-reopen muna.')
  if (m.exchangeGroup) await CashMovement.deleteMany({ tenant: req.tenantId, exchangeGroup: m.exchangeGroup })
  else await m.deleteOne()
  await audit(req, {
    action: 'cash.movement.delete',
    subject: `Kaha ${m.businessDate}`,
    summary: `Binura: ${m.type} ${m.method} ₱${m.amount} · ${m.reason}`,
    amount: m.direction === 'IN' ? -m.amount : m.amount
  })
  res.json({ ok: true })
})

/* ------------------------------------------------------------------ */
/* CLOSE / REOPEN                                                       */
/* ------------------------------------------------------------------ */

// Blind count: hindi makikita ng Cashier ang inaasahan hangga't hindi sarado
const isBlind = (req, session) => req.user.role === 'Cashier' && req.settings.blindCashCount && session?.status !== 'Closed'

const hideResult = counts => (counts || []).map(({ countedCash, denominations, remarks, countedBy, countedAt }) => ({ countedCash, denominations, remarks, countedBy, countedAt }))

// Bilang ng pera: kada denomination o diretsong total
function readCount (b) {
  let denominations
  let counted
  if (b.denominations && typeof b.denominations === 'object') {
    denominations = []
    counted = 0
    for (const d of DENOMINATIONS) {
      const pcs = Math.floor(Number(b.denominations[d] || 0))
      if (!(pcs >= 0)) throw badRequest('Invalid na bilang.')
      if (pcs) {
        denominations.push({ value: d, count: pcs })
        counted += d * pcs
      }
    }
    counted = round2(counted)
  } else {
    counted = round2(b.countedCash)
  }
  if (!(counted >= 0)) throw badRequest('Ilagay ang nabilang na pera.')
  return { countedCash: counted, denominations }
}

const noteOf = b => String(b.remarks || '').trim().slice(0, 300)
const hasNote = v => String(v || '').trim().length >= 3

// Kailangan ng paliwanag kapag hindi tugma. Hindi ito hinihingi sa blind count dahil malalaman ang resulta.
function assertExplained (req, session, variance, remarks) {
  if (!variance || hasNote(remarks) || isBlind(req, session)) return
  throw badRequest(`${variance < 0 ? 'Kulang' : 'Sobra'} ng ₱${Math.abs(variance).toLocaleString('en-PH')}. Ilagay ang paliwanag.`)
}

// Bilang nang hindi nagsasara (ngayong araw lang)
router.post('/count', CASH_ROLES, withBranch(), async (req, res) => {
  const b = req.body || {}
  const date = toBusinessDate()
  const key = { tenant: req.tenantId, branch: req.branchId, businessDate: date }
  const s = await CashSession.findOne(key).lean()
  if (!s) throw badRequest('Hindi pa nabubuksan ang kaha para sa araw na ito.')
  if (s.status === 'Closed') throw new HttpError(409, 'Sarado na ang kaha.')

  const { countedCash, denominations } = readCount(b)
  const { summary } = await computeLedger({ tenant: req.tenantId, branch: req.branchId, date })
  const variance = round2(countedCash - summary.expected)
  const remarks = noteOf(b)
  assertExplained(req, s, variance, remarks)
  const saved = await CashSession.updateOne(
    { ...key, status: 'Open', [`counts.${MAX_COUNTS - 1}`]: { $exists: false } },
    { $push: { counts: { countedCash, denominations, expectedCash: summary.expected, variance, remarks, countedBy: req.user._id, countedAt: new Date() } } }
  )
  if (!saved.modifiedCount) throw new HttpError(409, `Hindi na-save. Sarado na ang kaha o umabot na sa ${MAX_COUNTS} ang bilang ngayong araw.`)
  res.status(201).json(isBlind(req, s) ? { countedCash } : { countedCash, expectedCash: summary.expected, variance })
})

// Paliwanag pagkatapos isara (blind count: noon lang nakita ang resulta). Isang beses lang.
router.post('/closing-note', CASH_ROLES, withBranch(), async (req, res) => {
  const date = resolveDate(req, req.body?.date)
  const remarks = noteOf(req.body || {})
  if (!hasNote(remarks)) throw badRequest('Ilagay ang paliwanag.')
  const s = await CashSession.findOne({ tenant: req.tenantId, branch: req.branchId, businessDate: date })
  if (s?.status !== 'Closed') throw badRequest('Hindi pa sarado ang kaha.')
  if (hasNote(s.closing.remarks)) throw new HttpError(409, 'May paliwanag na ang pagsasarang ito.')
  s.closing.remarks = remarks
  await s.save()
  res.json({ ok: true })
})

router.post('/close', CASH_ROLES, withBranch(), async (req, res) => {
  const b = req.body || {}
  const date = resolveDate(req, b.date)
  const s = await CashSession.findOne({ tenant: req.tenantId, branch: req.branchId, businessDate: date })
  if (!s) throw badRequest('Hindi pa nabubuksan ang kaha para sa araw na ito.')
  if (s.status === 'Closed') throw new HttpError(409, 'Sarado na ang kaha.')

  const { countedCash, denominations } = readCount(b)
  const { summary } = await computeLedger({ tenant: req.tenantId, branch: req.branchId, date })
  const variance = round2(countedCash - summary.expected)
  const remarks = noteOf(b)
  assertExplained(req, s, variance, remarks)
  s.status = 'Closed'
  s.closing = {
    countedCash,
    denominations,
    expectedCash: summary.expected,
    variance,
    closedBy: req.user._id,
    closedAt: new Date(),
    remarks
  }
  await s.save()
  res.json(s)
})

router.post('/reopen', ADMIN, withBranch(), async (req, res) => {
  const date = resolveDate(req, req.body?.date)
  const s = await CashSession.findOne({ tenant: req.tenantId, branch: req.branchId, businessDate: date })
  if (!s || s.status !== 'Closed') throw badRequest('Walang saradong kaha sa araw na iyon.')
  const prev = s.closing
  await audit(req, {
    action: 'cash.reopen',
    subject: `Kaha ${date}`,
    summary: `Binuksan ulit · dating bilang ₱${prev.countedCash}, ${prev.variance < 0 ? `kulang ₱${-prev.variance}` : prev.variance > 0 ? `sobra ₱${prev.variance}` : 'tugma'}`,
    reason: String(req.body?.reason || ''),
    amount: 0,
    details: { countedCash: prev.countedCash, expectedCash: prev.expectedCash, variance: prev.variance }
  })
  s.status = 'Open'
  s.closing = {}
  await s.save()
  res.json(s)
})

export default router
