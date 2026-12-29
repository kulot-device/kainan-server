import { Router } from 'express'
import mongoose from 'mongoose'
import InventoryItem, { INVENTORY_CATEGORIES } from '../models/InventoryItem.js'
import StockLevel from '../models/StockLevel.js'
import InventoryTransaction, { MOVEMENT_TYPES } from '../models/InventoryTransaction.js'
import MenuItem from '../models/MenuItem.js'
import AddOn from '../models/AddOn.js'
import Branch from '../models/Branch.js'
import Expense from '../models/Expense.js'
import { knownShop, protect, requireRole, withBranch } from '../middleware/auth.js'
import { applyMovement, roundQty } from '../utils/inventory.js'
import { badRequest, notFound, pick, round2, forbidden } from '../utils/http.js'
import { toBusinessDate, isValidDateKey } from '../utils/dates.js'

const router = Router()
router.use(protect, knownShop)

const ADMIN = requireRole('Owner', 'Manager')
const OWNER = requireRole('Owner')

const dup = e => {
  if (e.code === 11000) throw badRequest('May inventory item na ganyan ang pangalan.')
  throw e
}

function cleanItem (data) {
  if (data.name !== undefined && !String(data.name).trim()) throw badRequest('Ilagay ang pangalan.')
  if (data.category !== undefined && !INVENTORY_CATEGORIES.includes(data.category)) throw badRequest('Invalid na category.')
  if (data.unit !== undefined && !String(data.unit).trim()) throw badRequest('Ilagay ang unit (hal. kg, pcs).')
  for (const k of ['unitCost', 'minimumStock']) {
    if (data[k] !== undefined) {
      data[k] = Number(data[k])
      if (!(data[k] >= 0)) throw badRequest('Invalid na numero.')
    }
  }
  return data
}

async function loadItem (req, id = req.params.id) {
  if (!mongoose.isValidObjectId(id)) throw notFound('Hindi nahanap ang item.')
  const item = await InventoryItem.findOne({ _id: id, tenant: req.tenantId, business: req.businessId })
  if (!item) throw notFound('Hindi nahanap ang item.')
  return item
}

/* ------------------------------------------------------------------ */
/* ITEMS + STOCK SA BRANCH                                              */
/* ------------------------------------------------------------------ */

router.get('/items', ADMIN, withBranch(), async (req, res) => {
  const [items, levels, menus, addOns] = await Promise.all([
    InventoryItem.find({ tenant: req.tenantId, business: req.businessId }).sort({ category: 1, name: 1 }).lean(),
    StockLevel.find({ tenant: req.tenantId, branch: req.branchId }).lean(),
    MenuItem.find({ tenant: req.tenantId, business: req.businessId, $or: [{ 'recipe.0': { $exists: true } }, { 'sizes.recipe.0': { $exists: true } }] }).select('name recipe sizes').lean(),
    AddOn.find({ tenant: req.tenantId, business: req.businessId, 'recipe.0': { $exists: true } }).select('name recipe').lean()
  ])
  const levelMap = new Map(levels.map(l => [String(l.item), l]))

  // Saan ginagamit ang bawat sangkap
  const usedIn = new Map()
  for (const m of [...menus, ...addOns]) {
    const used = new Set([...(m.recipe || []), ...(m.sizes || []).flatMap(s => s.recipe || [])].map(r => String(r.item)))
    for (const k of used) {
      if (!usedIn.has(k)) usedIn.set(k, [])
      usedIn.get(k).push(m.name)
    }
  }

  res.json(items.map(i => {
    const lvl = levelMap.get(String(i._id))
    const quantity = roundQty(lvl?.quantity || 0)
    const minimum = lvl?.minimumStock ?? i.minimumStock
    return {
      ...i,
      quantity,
      branchMinimum: lvl?.minimumStock ?? null,
      effectiveMinimum: minimum,
      status: quantity < 0 ? 'Negative' : quantity === 0 ? 'Out' : quantity <= minimum ? 'Low' : 'OK',
      stockValue: round2(Math.max(0, quantity) * i.unitCost),
      usedIn: usedIn.get(String(i._id)) || []
    }
  }))
})

router.post('/items', OWNER, async (req, res) => {
  const data = cleanItem(pick(req.body, ['name', 'category', 'unit', 'unitCost', 'minimumStock', 'isActive']))
  if (!data.name || !data.unit) throw badRequest('Ilagay ang pangalan at unit.')
  try {
    res.status(201).json(await InventoryItem.create({ ...data, tenant: req.tenantId, business: req.businessId }))
  } catch (e) { dup(e) }
})

router.put('/items/:id', OWNER, async (req, res) => {
  const item = await loadItem(req)
  Object.assign(item, cleanItem(pick(req.body, ['name', 'category', 'unit', 'unitCost', 'minimumStock', 'isActive'])))
  try { await item.save() } catch (e) { dup(e) }
  res.json(item)
})

router.delete('/items/:id', OWNER, async (req, res) => {
  const item = await loadItem(req)
  if (await InventoryTransaction.exists({ tenant: req.tenantId, item: item._id })) {
    throw badRequest('May history na ang item na ito. I-deactivate na lang.')
  }
  const inRecipe = await MenuItem.exists({ tenant: req.tenantId, $or: [{ 'recipe.item': item._id }, { 'sizes.recipe.item': item._id }] }) ||
    await AddOn.exists({ tenant: req.tenantId, 'recipe.item': item._id })
  if (inRecipe) throw badRequest('Ginagamit pa ito sa recipe. Tanggalin muna sa recipe.')
  await StockLevel.deleteMany({ tenant: req.tenantId, item: item._id })
  await item.deleteOne()
  res.json({ ok: true })
})

// Minimum stock para sa branch na ito lang (null = default ng item)
router.put('/items/:id/minimum', ADMIN, withBranch(), async (req, res) => {
  const item = await loadItem(req)
  const raw = req.body?.minimumStock
  const minimumStock = raw === null || raw === '' || raw === undefined ? null : Number(raw)
  if (minimumStock !== null && !(minimumStock >= 0)) throw badRequest('Invalid na minimum.')
  const lvl = await StockLevel.findOneAndUpdate(
    { tenant: req.tenantId, branch: req.branchId, item: item._id },
    { $set: { minimumStock } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  )
  res.json(lvl)
})

/* ------------------------------------------------------------------ */
/* MOVEMENTS                                                            */
/* ------------------------------------------------------------------ */

/*
| POST /movements
| type: 'Stock In' | 'Wastage' | 'Adjustment' | 'Count'
|  - Count = physical count; ginagawang Adjustment ang diperensya
|  - Stock In: pwedeng i-record din bilang gastos (recordExpense)
*/
router.post('/movements', ADMIN, withBranch(), async (req, res) => {
  const b = req.body || {}
  const item = await loadItem(req, b.item)
  if (!item.isActive) throw badRequest('Naka-deactivate ang item na ito.')

  const base = { tenant: req.tenantId, branch: req.branchId, item, user: req.user._id, reason: b.reason }
  let tx

  if (b.type === 'Stock In') {
    const quantity = Number(b.quantity)
    const unitCost = b.unitCost === undefined || b.unitCost === '' ? item.unitCost : Number(b.unitCost)
    if (!(unitCost >= 0)) throw badRequest('Invalid na presyo kada unit.')

    let expense = null
    if (b.recordExpense) {
      const category = b.expenseCategory || req.settings.expenseCategories[0]
      if (!req.settings.expenseCategories.includes(category)) throw badRequest('Invalid na expense category.')
      expense = await Expense.create({
        tenant: req.tenantId,
        branch: req.branchId,
        description: item.name,
        category,
        amount: round2(unitCost * quantity),
        quantity,
        unit: item.unit,
        date: toBusinessDate(),
        paidFrom: b.paidFrom === 'Owner' ? 'Owner' : 'Store',
        remarks: 'Galing sa inventory stock in',
        recordedBy: req.user._id
      })
    }
    tx = await applyMovement({ ...base, type: 'Stock In', quantity, unitCost, expense: expense?._id })

    // I-update ang huling presyo ng bili
    if (unitCost !== item.unitCost && unitCost > 0) {
      item.unitCost = unitCost
      await item.save()
    }
  } else if (b.type === 'Wastage') {
    if (!String(b.reason || '').trim()) throw badRequest('Ilagay ang dahilan (hal. nasira, expired).')
    tx = await applyMovement({ ...base, type: 'Wastage', quantity: b.quantity, allowNegative: true })
  } else if (b.type === 'Adjustment') {
    tx = await applyMovement({ ...base, type: 'Adjustment', quantity: b.quantity, allowNegative: true })
  } else if (b.type === 'Count') {
    const counted = Number(b.quantity)
    if (!(counted >= 0)) throw badRequest('Invalid na bilang.')
    const lvl = await StockLevel.findOne({ tenant: req.tenantId, branch: req.branchId, item: item._id }).lean()
    const diff = roundQty(counted - (lvl?.quantity || 0))
    if (!diff) return res.json({ unchanged: true, quantity: counted })
    tx = await applyMovement({
      ...base, type: 'Adjustment', quantity: diff, allowNegative: true,
      reason: b.reason || `Physical count: ${counted} ${item.unit}`
    })
  } else {
    throw badRequest('Invalid na uri ng galaw.')
  }

  res.status(201).json(tx)
})

/*
| Ilipat ang stock sa ibang branch (hal. galing commissary).
| Kailangang may access ang user sa parehong branch.
*/
router.post('/transfer', ADMIN, withBranch(), async (req, res) => {
  const b = req.body || {}
  const item = await loadItem(req, b.item)
  if (!mongoose.isValidObjectId(b.toBranch) || String(b.toBranch) === String(req.branchId)) {
    throw badRequest('Pumili ng ibang branch na padadalhan.')
  }
  const to = await Branch.findOne({ _id: b.toBranch, tenant: req.tenantId, business: req.businessId, isActive: true })
  if (!to) throw badRequest('Hindi nahanap ang branch na padadalhan.')
  if (!req.user.canAccessBranch(to._id)) throw forbidden('Wala kang access sa branch na padadalhan.')

  const reason = String(b.reason || '').trim()
  const out = await applyMovement({
    tenant: req.tenantId, branch: req.branchId, item, type: 'Transfer Out', quantity: b.quantity,
    otherBranch: to._id, user: req.user._id, reason: reason || `Papunta sa ${to.name}`
  })
  const inTx = await applyMovement({
    tenant: req.tenantId, branch: to._id, item, type: 'Transfer In', quantity: b.quantity, unitCost: out.unitCost,
    otherBranch: req.branchId, user: req.user._id, reason: reason || `Galing sa ${req.branch.name}`
  })
  res.status(201).json({ out, in: inTx })
})

router.get('/movements', ADMIN, withBranch(), async (req, res) => {
  const filter = { tenant: req.tenantId, branch: req.branchId }
  if (mongoose.isValidObjectId(req.query.item)) filter.item = req.query.item
  if (req.query.type && MOVEMENT_TYPES.includes(req.query.type)) filter.type = req.query.type
  const { from, to } = req.query
  if (isValidDateKey(from) || isValidDateKey(to)) {
    filter.businessDate = {}
    if (isValidDateKey(from)) filter.businessDate.$gte = from
    if (isValidDateKey(to)) filter.businessDate.$lte = to
  }
  const limit = Math.min(500, Number(req.query.limit) || 200)
  res.json(await InventoryTransaction.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('item', 'name unit')
    .populate('performedBy', 'name username')
    .populate('otherBranch', 'name')
    .populate('order', 'orderNumber businessDate')
    .lean())
})

export default router
