import { Router } from 'express'
import mongoose from 'mongoose'
import Order from '../models/Order.js'
import MenuItem from '../models/MenuItem.js'
import AddOn from '../models/AddOn.js'
import { nextSequence } from '../models/Counter.js'
import { protect, requireRole, withBranch } from '../middleware/auth.js'
import { badRequest, notFound, forbidden, round2, HttpError } from '../utils/http.js'
import { audit } from '../utils/audit.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'
import {
  recipeRequirements, assertIngredients, deductIngredients, restoreIngredients,
  syncIngredients, reservePortions, releasePortions
} from '../utils/inventory.js'
import { optionText, resolveChoices } from '../utils/variants.js'

const router = Router()
router.use(protect)

const POS_ROLES = requireRole('Owner', 'Manager', 'Cashier')
const KITCHEN_ROLES = requireRole('Owner', 'Manager', 'Cashier', 'Kitchen')
const ADMIN = requireRole('Owner', 'Manager')

// Senior Citizen / PWD discount (RA 9994 / RA 10754): 20%
// Pinasimple: 20% ng subtotal, walang hiwalay na VAT computation.
const SENIOR_PWD_RATE = 0.2

/* ------------------------------------------------------------------ */
/* HELPERS                                                              */
/* ------------------------------------------------------------------ */

const sumPrices = list => (list || []).reduce((s, x) => s + x.price, 0)

/*
| Buuin ang order lines mula sa request. Laging galing sa database
| ang presyo (hindi pinagkakatiwalaan ang presyo mula sa client).
*/
async function buildLines (req, rawItems, orderType, { offline = false } = {}) {
  if (!Array.isArray(rawItems) || !rawItems.length) throw badRequest('Walang laman ang order.')
  if (rawItems.length > 100) throw badRequest('Masyadong maraming items sa isang order.')

  const menuIds = rawItems.map(i => i.menuItem).filter(mongoose.isValidObjectId)
  const addOnIds = rawItems.flatMap(i => (Array.isArray(i.addOns) ? i.addOns : []))
    .filter(mongoose.isValidObjectId)

  const [menuItems, addOns] = await Promise.all([
    MenuItem.find({ tenant: req.tenantId, business: req.businessId, _id: { $in: menuIds } }),
    AddOn.find({ tenant: req.tenantId, business: req.businessId, _id: { $in: addOnIds } }).lean()
  ])
  const menuMap = new Map(menuItems.map(m => [String(m._id), m]))
  const addOnMap = new Map(addOns.map(a => [String(a._id), a]))

  const lines = rawItems.map(raw => {
    const m = menuMap.get(String(raw.menuItem))
    if (!m) throw badRequest('May item na wala na sa menu. I-refresh ang POS.')
    // Offline na benta: naibenta na, kaya hindi na hinaharang
    if (!offline && !m.isAvailableAt(req.branchId)) throw badRequest(`Ubos na / hindi available: ${m.name}`)

    const quantity = Math.floor(Number(raw.quantity))
    if (!(quantity >= 1 && quantity <= 999)) throw badRequest(`Invalid na dami para sa ${m.name}.`)

    const allowed = m.addOns.length ? new Set(m.addOns.map(String)) : null
    const rawAddOns = Array.isArray(raw.addOns) ? raw.addOns : []
    if (rawAddOns.length && m.allowAddOns === false) throw badRequest(`Walang add-ons ang ${m.name}.`)
    if (rawAddOns.length > 20) throw badRequest('Masyadong maraming add-ons.')
    const lineAddOns = rawAddOns.map(id => {
      const a = addOnMap.get(String(id))
      if (!a || (!offline && !a.isAvailable)) throw badRequest(`Hindi available ang add-on para sa ${m.name}.`)
      if (allowed && !allowed.has(String(a._id))) throw badRequest(`Hindi pwede ang ${a.name} sa ${m.name}.`)
      return { addOn: a._id, name: a.name, price: a.price }
    })

    const { size, options } = resolveChoices(m, raw, { offline })
    const unitPrice = m.resolvePrice(req.branchId, orderType, size)
    const extras = sumPrices(options) + sumPrices(lineAddOns)

    return {
      menuItem: m._id,
      name: size ? `${m.name} (${size.name})` : m.name,
      size: size?._id || null,
      options,
      quantity,
      unitPrice,
      addOns: lineAddOns,
      notes: String(raw.notes || '').trim().slice(0, 200),
      lineTotal: round2((unitPrice + extras) * quantity)
    }
  })
  return { lines, menuMap }
}

/*
| Inventory para sa mga bagong order lines:
|  1. (opsyonal) harangin kung kulang ang sangkap
|  2. bawasan ang menu stock (servings) — atomic
|  3. i-save ang order (save callback)
|  4. ibawas ang sangkap ayon sa recipe
*/
async function saveWithInventory (req, order, lines, menuMap, save, { offline = false } = {}) {
  const tenant = req.tenantId
  const branch = req.branchId
  const settings = req.settings
  const useInventory = settings.inventoryEnabled !== false

  const need = useInventory ? await recipeRequirements(tenant, lines) : new Map()
  if (useInventory && settings.blockOnLowIngredients && !offline) await assertIngredients({ tenant, branch, need })

  await reservePortions({ tenant, branch, lines, menuItems: menuMap, force: offline })
  try {
    await save()
  } catch (err) {
    await releasePortions({ tenant, branch, lines })
    throw err
  }

  if (need.size) {
    try {
      await deductIngredients({ tenant, branch, need, order, user: req.user._id })
    } catch (err) {
      // Huwag ipabagsak ang order (nai-save na); i-log para maayos
      console.error('Inventory deduction failed for order', String(order._id), err)
    }
  }
}

function computeDiscount (raw, subtotal) {
  const type = raw?.type || 'None'
  if (type === 'None') return { type: 'None', value: 0, amount: 0, reference: '' }
  if (type === 'Senior' || type === 'PWD') {
    const reference = String(raw.reference || '').trim()
    if (!reference) throw badRequest('Ilagay ang ID number ng Senior/PWD.')
    return { type, value: SENIOR_PWD_RATE * 100, amount: round2(subtotal * SENIOR_PWD_RATE), reference }
  }
  if (type === 'Promo') {
    const value = Number(raw.value)
    if (!(value >= 0)) throw badRequest('Invalid na discount.')
    return { type, value, amount: round2(Math.min(value, subtotal)), reference: String(raw.reference || '').trim() }
  }
  throw badRequest('Invalid na uri ng discount.')
}

function recomputeTotals (order) {
  order.subtotal = round2(order.items.reduce((s, i) => s + i.lineTotal, 0))
  const d = computeDiscount(order.discount, order.subtotal)
  order.discount = d
  order.total = round2(Math.max(0, order.subtotal - d.amount + (order.deliveryFee || 0)))
}

/*
| I-validate ang payments. Pwedeng hatiin (split) sa iba't ibang method.
| Ang kabuuang `amount` ay dapat eksaktong katumbas ng total.
| Sa Cash, `tendered` = inabot ng customer; kinukwenta ang sukli.
*/
function buildPayments (req, rawPayments, total, { paidAt = new Date(), businessDate = toBusinessDate() } = {}) {
  const list = Array.isArray(rawPayments) ? rawPayments : rawPayments ? [rawPayments] : []
  if (!list.length) throw badRequest('Walang payment na nailagay.')
  const methods = req.settings.paymentMethods

  const payments = list.map(p => {
    const method = String(p.method || '')
    if (!methods.includes(method)) throw badRequest(`Hindi tinatanggap ang payment method: ${method || '(wala)'}`)
    const amount = round2(p.amount ?? total)
    if (!(amount > 0)) throw badRequest('Invalid na halaga ng bayad.')
    let tendered = amount
    let change = 0
    if (method === 'Cash') {
      tendered = round2(p.tendered ?? amount)
      if (tendered < amount) throw badRequest('Kulang ang perang inabot.')
      change = round2(tendered - amount)
    }
    return {
      method, amount, tendered, change,
      reference: String(p.reference || '').trim().slice(0, 60),
      receivedBy: req.user._id,
      paidAt,
      businessDate
    }
  })

  const sum = round2(payments.reduce((s, p) => s + p.amount, 0))
  if (sum !== round2(total)) {
    throw new HttpError(400, `Hindi tugma ang bayad (₱${sum}) sa total (₱${round2(total)}).`, { code: 'PAYMENT_MISMATCH', total: round2(total), paid: sum })
  }
  return payments
}

function maybeComplete (order) {
  if (order.status === 'Open' && order.paymentStatus === 'Paid' && order.kitchenStatus === 'Served') {
    order.status = 'Completed'
    order.completedAt = new Date()
  }
}

async function loadOrder (req, { lean = false } = {}) {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound('Hindi nahanap ang order.')
  const q = Order.findOne({ _id: req.params.id, tenant: req.tenantId, branch: req.branchId })
  const order = lean ? await q.lean() : await q
  if (!order) throw notFound('Hindi nahanap ang order.')
  return order
}

const populateOrder = q => q.populate('cashier', 'name username').populate('payments.receivedBy', 'name username')

/* ------------------------------------------------------------------ */
/* LIST / GET                                                           */
/* ------------------------------------------------------------------ */

router.get('/', withBranch(), async (req, res) => {
  const filter = { tenant: req.tenantId, branch: req.branchId }
  const { status, paymentStatus, date, from, to } = req.query

  if (status) filter.status = { $in: String(status).split(',') }
  if (paymentStatus) filter.paymentStatus = paymentStatus
  if (date && isValidDateKey(date)) filter.businessDate = date
  else if (from || to) {
    filter.businessDate = {}
    if (isValidDateKey(from)) filter.businessDate.$gte = from
    if (isValidDateKey(to)) filter.businessDate.$lte = to
  }
  // Default: Open orders + lahat ng orders ngayong araw
  if (!status && !date && !from && !to) {
    delete filter.status
    filter.$or = [{ status: 'Open' }, { businessDate: toBusinessDate() }]
  }

  const limit = Math.min(500, Number(req.query.limit) || 200)
  res.json(await populateOrder(Order.find(filter).sort({ createdAt: -1 }).limit(limit)).lean())
})

router.get('/kitchen', KITCHEN_ROLES, withBranch(), async (req, res) => {
  const orders = await Order.find({
    tenant: req.tenantId,
    branch: req.branchId,
    status: { $ne: 'Void' },
    kitchenStatus: { $in: ['Queued', 'Preparing', 'Ready'] }
  }).sort({ createdAt: 1 }).limit(100).lean()
  res.json(orders)
})

router.get('/tables', withBranch(), async (req, res) => {
  const open = await Order.find({
    tenant: req.tenantId, branch: req.branchId, status: 'Open', tableNumber: { $ne: null }
  }).select('tableNumber orderNumber total paymentStatus kitchenStatus customerName createdAt').lean()
  res.json({ tableCount: req.branch.tableCount, occupied: open })
})

router.get('/:id', withBranch(), async (req, res) => {
  const order = await populateOrder(
    Order.findOne({ _id: req.params.id, tenant: req.tenantId, branch: req.branchId })
  ).lean()
  if (!order) throw notFound('Hindi nahanap ang order.')
  res.json(order)
})

/* ------------------------------------------------------------------ */
/* CREATE                                                               */
/* ------------------------------------------------------------------ */

const OFFLINE_MAX_AGE = 3 * 24 * 60 * 60 * 1000
const CLIENT_ID = /^[\w-]{8,64}$/

router.post('/', POS_ROLES, withBranch(), async (req, res) => {
  const b = req.body || {}
  const settings = req.settings

  /*
  | Offline sync: may `clientId` na gawa ng device. Kapag naipadala na
  | dati (hal. nawala ang sagot ng server), ibalik lang ang dating order.
  */
  let clientId = null
  if (b.clientId !== undefined && b.clientId !== null) {
    if (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId)) throw badRequest('Invalid na clientId.')
    clientId = b.clientId
    const dup = await Order.findOne({ tenant: req.tenantId, clientId })
    if (dup) return res.status(200).json({ ...dup.toJSON(), duplicate: true })
  }

  // Oras ng aktwal na benta (kapag ginawa offline)
  const now = new Date()
  let soldAt = now
  if (clientId && b.offlineCreatedAt) {
    const t = new Date(b.offlineCreatedAt)
    if (!Number.isNaN(t.getTime()) && t <= new Date(now.getTime() + 5 * 60000) && now - t <= OFFLINE_MAX_AGE) {
      soldAt = t < now ? t : now
    }
  }
  // Galing sa offline queue (naibenta na) — kahit lumang petsa
  const offline = Boolean(clientId && b.offlineCreatedAt)

  const orderType = b.orderType || settings.defaultOrderType
  if (!settings.orderTypes.includes(orderType)) throw badRequest('Hindi tinatanggap ang order type na ito.')

  let tableNumber = null
  let notes = String(b.notes || '').trim().slice(0, 300)
  if (settings.useTables && orderType === 'Dine-In' && b.tableNumber) {
    tableNumber = Math.floor(Number(b.tableNumber))
    if (!(tableNumber >= 1 && tableNumber <= req.branch.tableCount)) {
      throw badRequest(`Walang Table ${b.tableNumber} sa branch na ito.`)
    }
    const taken = await Order.exists({
      tenant: req.tenantId, branch: req.branchId, status: 'Open', tableNumber
    })
    if (taken) {
      if (!offline) throw badRequest(`May bukas pang order sa Table ${tableNumber}. Idagdag na lang doon.`)
      // Offline: huwag harangin; itala na lang sa notes
      notes = `[Table ${tableNumber}] ${notes}`.trim().slice(0, 300)
      tableNumber = null
    }
  }

  const { lines: items, menuMap } = await buildLines(req, b.items, orderType, { offline })
  const deliveryFee = orderType === 'Delivery' ? Math.max(0, round2(b.deliveryFee || 0)) : 0

  // Offline order na matagal na: hindi na ipapakita sa kusina
  const stale = offline && now - soldAt > 30 * 60000
  const order = new Order({
    tenant: req.tenantId,
    branch: req.branchId,
    orderType,
    tableNumber,
    customerName: String(b.customerName || '').trim().slice(0, 80),
    notes,
    items,
    discount: b.discount || { type: 'None' },
    deliveryFee,
    subtotal: 0,
    total: 0,
    cashier: req.user._id,
    kitchenStatus: settings.kitchenEnabled && !stale ? 'Queued' : 'Served',
    ...(clientId ? { clientId, syncedAt: now } : {}),
    ...(offline ? { offlineCreatedAt: soldAt, createdAt: soldAt } : {})
  })
  recomputeTotals(order)

  const businessDate = toBusinessDate(soldAt)
  const hasPayment = b.payments || b.payment
  if (settings.payFirst && !hasPayment && !offline) throw badRequest('Bayad muna bago i-proseso ang order.')
  if (hasPayment) {
    order.payments = buildPayments(req, b.payments || b.payment, order.total, { paidAt: soldAt, businessDate })
    order.amountPaid = order.total
    order.paymentStatus = 'Paid'
    order.paidAt = soldAt
  }

  order.businessDate = businessDate
  order.orderNumber = await nextSequence(req.tenantId, req.branchId, `order:${order.businessDate}`)
  maybeComplete(order)

  // Ang lines ay subdocs na ng order para makita ang stockDeducted
  try {
    await saveWithInventory(req, order, order.items, menuMap, () => order.save(), { offline })
  } catch (err) {
    // Sabay na sync ng parehong order mula sa dalawang request
    if (err.code === 11000 && clientId) {
      const dup = await Order.findOne({ tenant: req.tenantId, clientId })
      if (dup) return res.status(200).json({ ...dup.toJSON(), duplicate: true })
    }
    throw err
  }
  res.status(201).json(order)
})

/* ------------------------------------------------------------------ */
/* ADD ITEMS (sa bukas at hindi pa bayad na order)                      */
/* ------------------------------------------------------------------ */

router.post('/:id/items', POS_ROLES, withBranch(), async (req, res) => {
  const order = await loadOrder(req)
  if (order.status !== 'Open' || order.paymentStatus !== 'Unpaid') {
    throw badRequest('Hindi na pwedeng dagdagan ang order na ito.')
  }
  const { lines, menuMap } = await buildLines(req, req.body?.items, order.orderType)
  const start = order.items.length
  order.items.push(...lines)
  const added = order.items.slice(start)
  if (req.settings.kitchenEnabled) order.kitchenStatus = 'Queued'
  recomputeTotals(order)
  await saveWithInventory(req, order, added, menuMap, () => order.save())
  res.json(order)
})

/* ------------------------------------------------------------------ */
/* PAY                                                                  */
/* ------------------------------------------------------------------ */

router.post('/:id/pay', POS_ROLES, withBranch(), async (req, res) => {
  const order = await loadOrder(req)
  if (order.status === 'Void') throw badRequest('Na-void na ang order na ito.')
  if (order.paymentStatus === 'Paid') throw new HttpError(409, 'Bayad na ang order na ito.')

  // Pwedeng maglagay ng discount sa oras ng pagbayad
  if (req.body?.discount) {
    order.discount = req.body.discount
    recomputeTotals(order)
  }

  const payments = buildPayments(req, req.body?.payments || req.body?.payment, order.total)

  // Atomic: siguraduhing hindi pa nabayaran ng ibang cashier
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, tenant: req.tenantId, paymentStatus: 'Unpaid', status: 'Open', updatedAt: order.updatedAt },
    {
      $set: {
        payments,
        amountPaid: order.total,
        paymentStatus: 'Paid',
        paidAt: new Date(),
        discount: {
          type: order.discount.type,
          value: order.discount.value,
          amount: order.discount.amount,
          reference: order.discount.reference
        },
        subtotal: order.subtotal,
        total: order.total
      }
    },
    { returnDocument: 'after' }
  )
  if (!updated) throw new HttpError(409, 'Nagbago ang order habang binabayaran. I-refresh at subukan ulit.')

  maybeComplete(updated)
  await updated.save()
  res.json(updated)
})

/* ------------------------------------------------------------------ */
/* KITCHEN STATUS                                                       */
/* ------------------------------------------------------------------ */

const NEXT = { Queued: ['Preparing', 'Ready', 'Served'], Preparing: ['Ready', 'Served', 'Queued'], Ready: ['Served', 'Preparing'], Served: [] }

router.patch('/:id/kitchen', KITCHEN_ROLES, withBranch(), async (req, res) => {
  const order = await loadOrder(req)
  const to = req.body?.kitchenStatus
  if (order.status === 'Void') throw badRequest('Na-void na ang order na ito.')
  if (!NEXT[order.kitchenStatus]?.includes(to)) {
    throw badRequest(`Hindi pwedeng ilipat mula ${order.kitchenStatus} papuntang ${to}.`)
  }
  order.kitchenStatus = to
  maybeComplete(order)
  await order.save()
  res.json(order)
})

/* ------------------------------------------------------------------ */
/* VOID                                                                 */
/* ------------------------------------------------------------------ */

router.post('/:id/void', ADMIN, withBranch(), async (req, res) => {
  const order = await loadOrder(req)
  if (order.status === 'Void') throw badRequest('Na-void na ang order na ito.')
  const reason = String(req.body?.reason || '').trim()
  if (reason.length < 3) throw badRequest('Ilagay ang dahilan ng pag-void.')

  // Atomic para hindi madoble ang pagbalik ng stock
  const voided = await Order.findOneAndUpdate(
    { _id: order._id, tenant: req.tenantId, status: { $ne: 'Void' } },
    { $set: { status: 'Void', voidReason: reason.slice(0, 200), voidedBy: req.user._id, voidedAt: new Date(), voidBusinessDate: toBusinessDate() } },
    { returnDocument: 'after' }
  )
  if (!voided) throw badRequest('Na-void na ang order na ito.')

  // Ibalik ang servings at sangkap
  const deducted = voided.items.filter(i => i.stockDeducted)
  if (deducted.length) {
    await releasePortions({ tenant: req.tenantId, branch: req.branchId, lines: deducted })
    await voided.save()
  }
  await restoreIngredients({ tenant: req.tenantId, branch: req.branchId, order: voided, user: req.user._id })
  const refunded = voided.paymentStatus === 'Paid' ? netPaid(voided) : 0
  await audit(req, {
    action: 'order.void',
    order: voided._id,
    subject: `Order #${voided.orderNumber}`,
    summary: `${voided.items.length} item(s) · ${voided.paymentStatus === 'Paid' ? `ibinalik ang ${req.settings.currencySymbol || '₱'}${Number(refunded).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'hindi pa bayad'}`,
    reason,
    amount: -refunded,
    details: { before: snapshot(voided), orderDate: voided.businessDate }
  })
  res.json(voided)
})

/* ------------------------------------------------------------------ */
/* EDIT                                                                 */
/* ------------------------------------------------------------------ */

const isAdmin = req => ['Owner', 'Manager'].includes(req.user.role)

const netPaid = o => round2(
  o.payments.reduce((s, p) => s + p.amount, 0) - (o.refunds || []).reduce((s, r) => s + r.amount, 0)
)

function snapshot (o) {
  return {
    items: o.items.map(i => ({ name: i.name, quantity: i.quantity, addOns: [...(i.options || []).map(optionText), ...i.addOns.map(a => a.name)], lineTotal: i.lineTotal })),
    subtotal: o.subtotal,
    discount: o.discount?.amount || 0,
    total: o.total
  }
}

// "+1 Coke · −2 Lomi (Itlog)" — buod ng binago
function describeChanges (before, after) {
  const key = i => i.name + (i.addOns.length ? ` (${i.addOns.join(', ')})` : '')
  const qty = new Map()
  for (const i of before.items) qty.set(key(i), (qty.get(key(i)) || 0) - i.quantity)
  for (const i of after.items) qty.set(key(i), (qty.get(key(i)) || 0) + i.quantity)
  return [...qty].filter(([, n]) => n).map(([k, n]) => `${n > 0 ? '+' : '−'}${Math.abs(n)} ${k}`).join(' · ')
}

const sameAddOns = (old, raw) =>
  JSON.stringify(old.addOns.map(a => String(a.addOn)).sort()) ===
  JSON.stringify((Array.isArray(raw) ? raw : []).map(String).sort())

// Walang ipinadalang laki/pagpipilian (lumang app) = walang binago
const sameChoices = (old, r) =>
  (r.size === undefined || String(old.size || '') === String(r.size || '')) &&
  (r.options === undefined || JSON.stringify((old.options || []).map(optionText).sort()) ===
    JSON.stringify((Array.isArray(r.options) ? r.options : []).map(o => optionText(o || {})).sort()))

/*
| Buuin ang bagong listahan ng items. Ang linyang may `lineId` na hindi
| binago ang item, laki, pagpipilian at add-ons ay nananatili sa orihinal na presyo; ang iba
| ay kinukuwenta sa kasalukuyang presyo.
*/
async function planEdit (req, order) {
  if (order.status === 'Void') throw badRequest('Na-void na ang order na ito.')
  const admin = isAdmin(req)
  if (!admin) {
    if (order.paymentStatus === 'Paid' || order.status !== 'Open') {
      throw forbidden('Manager o Owner lang ang pwedeng mag-edit ng bayad o tapos nang order.')
    }
    if (order.businessDate !== toBusinessDate()) throw forbidden('Ngayong araw lang ang pwedeng i-edit ng Cashier.')
  }
  const raw = req.body?.items
  if (!Array.isArray(raw) || !raw.length) throw badRequest('Walang laman ang order. I-void o burahin na lang kung kanselado.')
  if (raw.length > 100) throw badRequest('Masyadong maraming items.')

  const existing = new Map(order.items.map(i => [String(i._id), i]))
  const slots = raw.map(r => {
    const old = r.lineId && existing.get(String(r.lineId))
    if (!old || String(old.menuItem) !== String(r.menuItem) || !sameAddOns(old, r.addOns) || !sameChoices(old, r)) return { raw: r }
    const quantity = Math.floor(Number(r.quantity))
    if (!(quantity >= 1 && quantity <= 999)) throw badRequest(`Invalid na dami para sa ${old.name}.`)
    const unit = old.unitPrice + sumPrices(old.options) + sumPrices(old.addOns)
    return {
      kept: {
        menuItem: old.menuItem,
        name: old.name,
        size: old.size || null,
        options: (old.options || []).map(o => ({ group: o.group, choice: o.choice, price: o.price })),
        quantity,
        unitPrice: old.unitPrice,
        addOns: old.addOns.map(a => ({ addOn: a.addOn, name: a.name, price: a.price })),
        notes: String(r.notes ?? old.notes ?? '').trim().slice(0, 200),
        lineTotal: round2(unit * quantity)
      }
    }
  })

  const freshRaw = slots.filter(s => s.raw).map(s => s.raw)
  let fresh = []
  let menuMap = new Map()
  if (freshRaw.length) ({ lines: fresh, menuMap } = await buildLines(req, freshRaw, order.orderType))
  let fi = 0
  const lines = slots.map(s => s.kept || fresh[fi++])

  // Kailangan ng menu docs ng luma at bagong items (para sa servings)
  const ids = [...new Set([...lines, ...order.items].map(l => String(l.menuItem)))].filter(id => !menuMap.has(id))
  if (ids.length) {
    for (const m of await MenuItem.find({ tenant: req.tenantId, _id: { $in: ids } })) menuMap.set(String(m._id), m)
  }

  const subtotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0))
  const discount = computeDiscount(order.discount, subtotal)
  const total = round2(Math.max(0, subtotal - discount.amount + (order.deliveryFee || 0)))
  const paid = order.paymentStatus === 'Paid' ? netPaid(order) : 0
  const difference = order.paymentStatus === 'Paid' ? round2(total - paid) : 0

  const before = snapshot(order)
  const after = snapshot({ items: lines, subtotal, discount, total })
  const changes = describeChanges(before, after)
  const notesChanged = lines.length !== order.items.length ||
    lines.some((l, i) => l.notes !== (order.items[i]?.notes || ''))
  return { lines, menuMap, subtotal, discount, total, paid, difference, before, after, changes, notesChanged }
}

router.post('/:id/edit-preview', POS_ROLES, withBranch(), async (req, res) => {
  const order = await loadOrder(req)
  const p = await planEdit(req, order)
  res.json({
    before: p.before,
    after: p.after,
    changes: p.changes,
    paymentStatus: order.paymentStatus,
    paid: p.paid,
    difference: p.difference
  })
})

/*
| POST /orders/:id/edit { items, reason, payments?, refundMethod? }
| Kapag bayad na: dagdag na bayad kung tumaas, refund kung bumaba.
*/
router.post('/:id/edit', POS_ROLES, withBranch(), async (req, res) => {
  const order = await loadOrder(req)
  const reason = String(req.body?.reason || '').trim()
  if (reason.length < 3) throw badRequest('Ilagay ang dahilan ng pag-edit.')
  const p = await planEdit(req, order)
  if (!p.changes && !p.notesChanged) throw badRequest('Walang binago sa order.')

  let settlement = { kind: 'None', method: '', amount: 0 }
  let newPayments = []
  let refund = null
  if (p.difference > 0) {
    newPayments = buildPayments(req, req.body?.payments, p.difference)
    settlement = { kind: 'Payment', method: newPayments.map(x => x.method).join(' + '), amount: p.difference }
  } else if (p.difference < 0) {
    const method = String(req.body?.refundMethod || 'Cash')
    if (!req.settings.paymentMethods.includes(method)) throw badRequest('Invalid na paraan ng refund.')
    refund = {
      method, amount: -p.difference, reason: reason.slice(0, 200),
      refundedBy: req.user._id, refundedAt: new Date(), businessDate: toBusinessDate()
    }
    settlement = { kind: 'Refund', method, amount: -p.difference }
  }

  // Servings: ibalik ang luma, kunin ang bago
  const tenant = req.tenantId
  const branch = req.branchId
  const oldDeducted = order.items.filter(i => i.stockDeducted).map(i => ({ menuItem: i.menuItem, quantity: i.quantity, stockDeducted: true }))
  const restoreOld = () => reservePortions({
    tenant, branch, lines: oldDeducted.map(l => ({ ...l, stockDeducted: false })), menuItems: p.menuMap
  }).catch(err => console.error('Could not restore servings after failed edit', String(order._id), err))
  await releasePortions({ tenant, branch, lines: oldDeducted })
  try {
    await reservePortions({ tenant, branch, lines: p.lines, menuItems: p.menuMap })
  } catch (err) {
    await restoreOld()
    throw err
  }

  // Ibalik sa kusina kung may nadagdag habang bukas pa
  const added = p.changes.includes('+')
  const kitchenStatus = added && order.status === 'Open' && req.settings.kitchenEnabled &&
    ['Ready', 'Served'].includes(order.kitchenStatus) ? 'Queued' : order.kitchenStatus

  const edit = { at: new Date(), by: req.user._id, reason: reason.slice(0, 200), before: p.before, after: p.after, settlement }
  const push = { edits: edit }
  if (newPayments.length) push.payments = { $each: newPayments }
  if (refund) push.refunds = refund

  const updated = await Order.findOneAndUpdate(
    { _id: order._id, tenant, updatedAt: order.updatedAt, status: { $ne: 'Void' } },
    {
      $set: {
        items: p.lines,
        subtotal: p.subtotal,
        discount: p.discount,
        total: p.total,
        kitchenStatus,
        ...(order.paymentStatus === 'Paid' ? { amountPaid: p.total } : {})
      },
      $push: push
    },
    { returnDocument: 'after', runValidators: true }
  )
  if (!updated) {
    await releasePortions({ tenant, branch, lines: p.lines })
    await restoreOld()
    throw new HttpError(409, 'Nagbago ang order habang ine-edit. I-refresh at subukan ulit.')
  }

  // Sangkap: i-adjust ayon sa bagong items
  if (req.settings.inventoryEnabled !== false) {
    try {
      const need = await recipeRequirements(tenant, p.lines)
      await syncIngredients({ tenant, branch, order: updated, need, user: req.user._id, reason: `Edit Order #${updated.orderNumber}` })
    } catch (err) {
      console.error('Inventory sync failed for edited order', String(updated._id), err)
    }
  }

  await audit(req, {
    action: 'order.edit',
    order: updated._id,
    subject: `Order #${updated.orderNumber}`,
    summary: (p.changes || 'Binago ang notes') +
      (settlement.kind === 'Payment' ? ` · dagdag-bayad ₱${settlement.amount} (${settlement.method})` : '') +
      (settlement.kind === 'Refund' ? ` · refund ₱${settlement.amount} (${settlement.method})` : ''),
    reason,
    amount: round2(p.total - p.before.total),
    details: { before: p.before, after: p.after, settlement, orderDate: updated.businessDate }
  })

  res.json(await populateOrder(Order.findById(updated._id)))
})

/*
| DELETE /orders/:id { reason } — burahin ang hindi pa bayad na order
| (hal. maling na-punch). Manager/Owner lang.
*/
router.delete('/:id', ADMIN, withBranch(), async (req, res) => {
  const order = await loadOrder(req)
  const reason = String(req.body?.reason || '').trim()
  if (reason.length < 3) throw badRequest('Ilagay ang dahilan ng pagbura.')
  if (order.paymentStatus !== 'Unpaid' || order.status === 'Void') {
    throw badRequest('Hindi pa bayad na order lang ang pwedeng burahin. I-void na lang ang bayad na.')
  }
  const deleted = await Order.findOneAndDelete({ _id: order._id, tenant: req.tenantId, paymentStatus: 'Unpaid', status: { $ne: 'Void' } })
  if (!deleted) throw new HttpError(409, 'Nagbago ang order. I-refresh at subukan ulit.')

  await releasePortions({ tenant: req.tenantId, branch: req.branchId, lines: deleted.items.filter(i => i.stockDeducted) })
  await restoreIngredients({ tenant: req.tenantId, branch: req.branchId, order: deleted, user: req.user._id, reason: `Binura ang Order #${deleted.orderNumber}` })
  await audit(req, {
    action: 'order.delete',
    subject: `Order #${deleted.orderNumber}`,
    summary: `${deleted.items.map(i => `${i.quantity} ${i.name}`).join(', ')} · ₱${deleted.total}`,
    reason,
    amount: 0,
    details: { before: snapshot(deleted), orderDate: deleted.businessDate, orderType: deleted.orderType, tableNumber: deleted.tableNumber }
  })
  res.json({ ok: true })
})

export default router
