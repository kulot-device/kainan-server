import { Router } from 'express'
import mongoose from 'mongoose'
import Category from '../models/Category.js'
import MenuItem from '../models/MenuItem.js'
import AddOn from '../models/AddOn.js'
import Branch from '../models/Branch.js'
import InventoryItem from '../models/InventoryItem.js'
import { protect, requireRole, withBranch } from '../middleware/auth.js'
import { badRequest, notFound, pick } from '../utils/http.js'
import { importMenu } from '../utils/menuImport.js'

const router = Router()
router.use(protect)

const ADMIN = requireRole('Owner', 'Manager')
const OWNER = requireRole('Owner')

const dup = (e, msg) => {
  if (e.code === 11000) throw badRequest(msg)
  throw e
}

/* ------------------------------------------------------------------ */
/* POS MENU: menu para sa isang branch, resolved na ang presyo          */
/* ------------------------------------------------------------------ */
router.get('/pos', withBranch(), async (req, res) => {
  const [categories, items, addOns] = await Promise.all([
    Category.find({ tenant: req.tenantId, isActive: true }).sort({ sortOrder: 1, name: 1 }).lean(),
    MenuItem.find({ tenant: req.tenantId }).sort({ sortOrder: 1, name: 1 }),
    AddOn.find({ tenant: req.tenantId, isAvailable: true }).sort({ sortOrder: 1, name: 1 }).lean()
  ])

  const activeCats = new Set(categories.map(c => String(c._id)))
  const orderTypes = req.tenant.settings.orderTypes

  res.json({
    categories,
    addOns,
    items: items
      .filter(i => activeCats.has(String(i.category)))
      .map(i => ({
        _id: i._id,
        name: i.name,
        description: i.description,
        category: i.category,
        allowAddOns: i.allowAddOns,
        addOns: i.addOns,
        available: i.isAvailableAt(req.branchId),
        // natitirang servings (null = walang bilang)
        stock: i.stockAt(req.branchId),
        // presyo kada order type para sa branch na ito
        prices: Object.fromEntries(orderTypes.map(t => [t, i.resolvePrice(req.branchId, t)]))
      }))
  })
})

/* ------------------------------------------------------------------ */
/* CATEGORIES                                                          */
/* ------------------------------------------------------------------ */
router.get('/categories', async (req, res) => {
  res.json(await Category.find({ tenant: req.tenantId }).sort({ sortOrder: 1, name: 1 }))
})

router.post('/categories', OWNER, async (req, res) => {
  const data = pick(req.body, ['name', 'icon', 'isActive'])
  if (!String(data.name || '').trim()) throw badRequest('Ilagay ang pangalan ng category.')
  const count = await Category.countDocuments({ tenant: req.tenantId })
  try {
    res.status(201).json(await Category.create({ ...data, sortOrder: count, tenant: req.tenantId }))
  } catch (e) { dup(e, 'May category na ganyan ang pangalan.') }
})

router.put('/categories/reorder', OWNER, async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter(mongoose.isValidObjectId) : []
  await Promise.all(ids.map((id, i) =>
    Category.updateOne({ _id: id, tenant: req.tenantId }, { sortOrder: i })))
  res.json({ ok: true })
})

router.put('/categories/:id', OWNER, async (req, res) => {
  const cat = await Category.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!cat) throw notFound('Hindi nahanap ang category.')
  Object.assign(cat, pick(req.body, ['name', 'icon', 'isActive', 'sortOrder']))
  try { await cat.save() } catch (e) { dup(e, 'May category na ganyan ang pangalan.') }
  res.json(cat)
})

router.delete('/categories/:id', OWNER, async (req, res) => {
  const cat = await Category.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!cat) throw notFound('Hindi nahanap ang category.')
  if (await MenuItem.exists({ tenant: req.tenantId, category: cat._id })) {
    throw badRequest('May menu items pa sa category na ito. Ilipat o burahin muna sila.')
  }
  await cat.deleteOne()
  res.json({ ok: true })
})

/* ------------------------------------------------------------------ */
/* MENU ITEMS                                                          */
/* ------------------------------------------------------------------ */
const ITEM_FIELDS = ['name', 'description', 'category', 'price', 'prices', 'allowAddOns', 'addOns', 'isAvailable', 'sortOrder', 'trackStock', 'recipe']

/*
| Linisin ang recipe: dapat galing sa parehong tenant ang mga sangkap.
*/
export async function cleanRecipe (tenantId, recipe) {
  const list = (Array.isArray(recipe) ? recipe : [])
    .filter(r => r && mongoose.isValidObjectId(r.item) && Number(r.quantity) > 0)
  const ids = [...new Set(list.map(r => String(r.item)))]
  if (ids.length > 30) throw badRequest('Masyadong maraming sangkap sa recipe.')
  const rows = await InventoryItem.find({ tenant: tenantId, _id: { $in: ids } }).select('_id').lean()
  const ok = new Set(rows.map(r => String(r._id)))
  const merged = new Map()
  for (const r of list) {
    if (!ok.has(String(r.item))) throw badRequest('May sangkap sa recipe na hindi nahanap.')
    merged.set(String(r.item), (merged.get(String(r.item)) || 0) + Number(r.quantity))
  }
  return [...merged].map(([item, quantity]) => ({ item, quantity }))
}

async function cleanItemData (req, data) {
  if (data.category !== undefined) {
    const ok = mongoose.isValidObjectId(data.category) &&
      await Category.exists({ _id: data.category, tenant: req.tenantId })
    if (!ok) throw badRequest('Invalid na category.')
  }
  if (data.addOns !== undefined) {
    const ids = (Array.isArray(data.addOns) ? data.addOns : []).filter(mongoose.isValidObjectId)
    const rows = await AddOn.find({ tenant: req.tenantId, _id: { $in: ids } }).select('_id').lean()
    data.addOns = rows.map(r => r._id)
  }
  if (data.recipe !== undefined) data.recipe = await cleanRecipe(req.tenantId, data.recipe)
  if (data.prices !== undefined) {
    const p = data.prices || {}
    const norm = v => (v === '' || v === null || v === undefined ? null : Number(v))
    data.prices = { dineIn: norm(p.dineIn), takeOut: norm(p.takeOut), delivery: norm(p.delivery) }
  }
  return data
}

router.get('/items', async (req, res) => {
  res.json(await MenuItem.find({ tenant: req.tenantId }).sort({ sortOrder: 1, name: 1 }))
})

router.post('/items', OWNER, async (req, res) => {
  const data = await cleanItemData(req, pick(req.body, ITEM_FIELDS))
  if (!String(data.name || '').trim()) throw badRequest('Ilagay ang pangalan ng item.')
  if (!data.category) throw badRequest('Pumili ng category.')
  if (!(Number(data.price) >= 0)) throw badRequest('Invalid na presyo.')
  if (data.sortOrder === undefined) {
    data.sortOrder = await MenuItem.countDocuments({ tenant: req.tenantId, category: data.category })
  }
  res.status(201).json(await MenuItem.create({ ...data, tenant: req.tenantId }))
})

router.put('/items/:id', OWNER, async (req, res) => {
  const item = await MenuItem.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!item) throw notFound('Hindi nahanap ang item.')
  Object.assign(item, await cleanItemData(req, pick(req.body, ITEM_FIELDS)))
  await item.save()
  res.json(item)
})

router.delete('/items/:id', OWNER, async (req, res) => {
  const r = await MenuItem.deleteOne({ _id: req.params.id, tenant: req.tenantId })
  if (!r.deletedCount) throw notFound('Hindi nahanap ang item.')
  res.json({ ok: true })
})

/*
| Per-branch override (presyo / available). Pwede rin ang Manager
| para sa mga branch na hawak niya — hal. i-"Ubos na" ang isang ulam.
*/
router.put('/items/:id/branch', ADMIN, withBranch(), async (req, res) => {
  const item = await MenuItem.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!item) throw notFound('Hindi nahanap ang item.')

  const b = req.body || {}
  let ov = item.branchOverrides.find(o => String(o.branch) === String(req.branchId))
  if (!ov) {
    item.branchOverrides.push({ branch: req.branchId })
    ov = item.branchOverrides[item.branchOverrides.length - 1]
  }
  if (b.isAvailable !== undefined) ov.isAvailable = !!b.isAvailable
  // Bilang ng servings (Manager o Owner). null/'' = walang bilang
  if (b.stock !== undefined) {
    ov.stock = b.stock === null || b.stock === '' ? null : Math.floor(Number(b.stock))
    if (ov.stock !== null && !(ov.stock >= 0 && ov.stock <= 100000)) throw badRequest('Invalid na bilang.')
  }
  if (b.price !== undefined) {
    // Owner lang ang pwedeng magbago ng presyo kada branch
    if (req.user.role !== 'Owner') throw badRequest('Owner lang ang pwedeng magbago ng presyo.')
    ov.price = b.price === null || b.price === '' ? null : Number(b.price)
    if (ov.price !== null && !(ov.price >= 0)) throw badRequest('Invalid na presyo.')
  }

  // Tanggalin ang override kung wala na itong epekto
  const empty = v => v === null || v === undefined
  if (ov.isAvailable !== false && empty(ov.price) && empty(ov.stock)) {
    item.branchOverrides = item.branchOverrides.filter(o => String(o.branch) !== String(req.branchId))
  }

  // Linisin ang overrides ng mga nabura nang branch
  const live = new Set((await Branch.find({ tenant: req.tenantId }).select('_id').lean()).map(x => String(x._id)))
  item.branchOverrides = item.branchOverrides.filter(o => live.has(String(o.branch)))

  await item.save()
  res.json(item)
})

/* ------------------------------------------------------------------ */
/* ADD-ONS                                                              */
/* ------------------------------------------------------------------ */
router.get('/add-ons', async (req, res) => {
  res.json(await AddOn.find({ tenant: req.tenantId }).sort({ sortOrder: 1, name: 1 }))
})

router.post('/add-ons', OWNER, async (req, res) => {
  const data = pick(req.body, ['name', 'price', 'isAvailable', 'recipe'])
  if (data.recipe !== undefined) data.recipe = await cleanRecipe(req.tenantId, data.recipe)
  if (!String(data.name || '').trim()) throw badRequest('Ilagay ang pangalan ng add-on.')
  if (!(Number(data.price) >= 0)) throw badRequest('Invalid na presyo.')
  const count = await AddOn.countDocuments({ tenant: req.tenantId })
  try {
    res.status(201).json(await AddOn.create({ ...data, sortOrder: count, tenant: req.tenantId }))
  } catch (e) { dup(e, 'May add-on na ganyan ang pangalan.') }
})

router.put('/add-ons/:id', ADMIN, async (req, res) => {
  const a = await AddOn.findOne({ _id: req.params.id, tenant: req.tenantId })
  if (!a) throw notFound('Hindi nahanap ang add-on.')
  // Manager: availability lang
  const fields = req.user.role === 'Owner' ? ['name', 'price', 'isAvailable', 'sortOrder', 'recipe'] : ['isAvailable']
  const data = pick(req.body, fields)
  if (data.recipe !== undefined) data.recipe = await cleanRecipe(req.tenantId, data.recipe)
  Object.assign(a, data)
  try { await a.save() } catch (e) { dup(e, 'May add-on na ganyan ang pangalan.') }
  res.json(a)
})

router.delete('/add-ons/:id', OWNER, async (req, res) => {
  const r = await AddOn.deleteOne({ _id: req.params.id, tenant: req.tenantId })
  if (!r.deletedCount) throw notFound('Hindi nahanap ang add-on.')
  await MenuItem.updateMany({ tenant: req.tenantId }, { $pull: { addOns: req.params.id } })
  res.json({ ok: true })
})

/* ------------------------------------------------------------------ */
/* IMPORT MULA SA EXCEL: { items, addOns, mode: update|skip, dryRun }    */
/* ------------------------------------------------------------------ */
router.post('/import', OWNER, async (req, res) => {
  res.json(await importMenu(req.tenantId, req.body))
})

export default router
