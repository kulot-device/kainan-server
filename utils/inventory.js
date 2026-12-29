import mongoose from 'mongoose'
import InventoryItem from '../models/InventoryItem.js'
import StockLevel from '../models/StockLevel.js'
import InventoryTransaction from '../models/InventoryTransaction.js'
import MenuItem from '../models/MenuItem.js'
import AddOn from '../models/AddOn.js'
import { badRequest, round2 } from './http.js'
import { toBusinessDate } from './dates.js'

const IN_TYPES = new Set(['Stock In', 'Void', 'Transfer In'])
const OUT_TYPES = new Set(['Sale', 'Wastage', 'Transfer Out'])

// 6 decimal places para sa mga sukat tulad ng 0.15 kg
export const roundQty = n => Math.round((Number(n) + Number.EPSILON) * 1e6) / 1e6

/*
|--------------------------------------------------------------------------
| applyMovement
|--------------------------------------------------------------------------
| Isang galaw ng stock sa isang branch + transaction record.
| `quantity` ay laging positive, maliban sa Adjustment (signed).
| allowNegative=false → hindi papayagang bumaba sa 0 ang stock.
*/
export async function applyMovement ({
  tenant, branch, item, type, quantity, unitCost, reason = '',
  order = null, otherBranch = null, expense = null, user = null,
  allowNegative = false
}) {
  let qty = roundQty(quantity)
  let direction
  if (type === 'Adjustment') {
    if (!qty) throw badRequest('Hindi pwedeng zero ang adjustment.')
    direction = qty > 0 ? 'IN' : 'OUT'
    qty = Math.abs(qty)
  } else {
    if (!(qty > 0)) throw badRequest('Dapat mas malaki sa zero ang dami.')
    if (IN_TYPES.has(type)) direction = 'IN'
    else if (OUT_TYPES.has(type)) direction = 'OUT'
    else throw badRequest('Invalid na uri ng galaw ng stock.')
  }

  const inv = item instanceof mongoose.Document || item?.unit
    ? item
    : await InventoryItem.findOne({ _id: item, tenant })
  if (!inv) throw badRequest('Hindi nahanap ang inventory item.')

  const key = { tenant, branch, item: inv._id }
  const delta = direction === 'IN' ? qty : -qty
  let level

  if (direction === 'OUT' && !allowNegative) {
    level = await StockLevel.findOneAndUpdate(
      { ...key, quantity: { $gte: qty } },
      { $inc: { quantity: -qty } },
      { returnDocument: 'after' }
    )
    if (!level) {
      const cur = await StockLevel.findOne(key).lean()
      throw badRequest(`Kulang ang stock ng ${inv.name}: ${roundQty(cur?.quantity || 0)} ${inv.unit} na lang.`)
    }
  } else {
    level = await StockLevel.findOneAndUpdate(
      key,
      { $inc: { quantity: delta } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    )
  }

  // Iwasan ang floating point na 0.30000000000000004
  const balance = roundQty(level.quantity)
  if (balance !== level.quantity) {
    await StockLevel.updateOne({ _id: level._id }, { $set: { quantity: balance } })
  }

  const cost = unitCost ?? inv.unitCost ?? 0
  return InventoryTransaction.create({
    tenant,
    branch,
    item: inv._id,
    type,
    direction,
    quantity: qty,
    unit: inv.unit,
    unitCost: cost,
    totalCost: round2(cost * qty),
    balanceAfter: balance,
    businessDate: toBusinessDate(),
    order,
    otherBranch,
    expense,
    reason: String(reason || '').slice(0, 200),
    performedBy: user
  })
}

/*
|--------------------------------------------------------------------------
| Recipe requirements ng mga order lines
|--------------------------------------------------------------------------
| Map<itemId, quantity> = Σ (recipe ng menu + ng laki + ng add-ons) × dami
*/
export async function recipeRequirements (tenant, lines) {
  const menuIds = [...new Set(lines.map(l => String(l.menuItem)))]
  const addOnIds = [...new Set(lines.flatMap(l => l.addOns.map(a => String(a.addOn))).filter(Boolean))]
  const [menus, addOns] = await Promise.all([
    MenuItem.find({ tenant, _id: { $in: menuIds } }).select('recipe sizes').lean(),
    addOnIds.length ? AddOn.find({ tenant, _id: { $in: addOnIds } }).select('recipe').lean() : []
  ])
  const menuRecipe = new Map(menus.map(m => [String(m._id), m.recipe || []]))
  const sizeRecipe = new Map(menus.flatMap(m => (m.sizes || []).map(s => [String(s._id), s.recipe || []])))
  const addOnRecipe = new Map(addOns.map(a => [String(a._id), a.recipe || []]))

  const need = new Map()
  const add = (recipe, times) => {
    for (const r of recipe) {
      const k = String(r.item)
      need.set(k, roundQty((need.get(k) || 0) + r.quantity * times))
    }
  }
  for (const l of lines) {
    add(menuRecipe.get(String(l.menuItem)) || [], l.quantity)
    if (l.size) add(sizeRecipe.get(String(l.size)) || [], l.quantity)
    for (const a of l.addOns) add(addOnRecipe.get(String(a.addOn)) || [], l.quantity)
  }
  return need
}

/*
| Suriin muna kung sapat ang sangkap (kapag blockOnLowIngredients).
*/
export async function assertIngredients ({ tenant, branch, need }) {
  if (!need.size) return
  const ids = [...need.keys()]
  const [items, levels] = await Promise.all([
    InventoryItem.find({ tenant, _id: { $in: ids } }).lean(),
    StockLevel.find({ tenant, branch, item: { $in: ids } }).lean()
  ])
  const have = new Map(levels.map(l => [String(l.item), l.quantity]))
  const short = items.filter(i => i.isActive && (have.get(String(i._id)) || 0) < need.get(String(i._id)))
  if (short.length) {
    throw badRequest(`Kulang ang sangkap: ${short.map(i => `${i.name} (${roundQty(have.get(String(i._id)) || 0)} ${i.unit})`).join(', ')}`)
  }
}

/*
| Ibawas ang sangkap para sa isang order (type "Sale").
| Sa puntong ito nasuri na (o pinayagan) ang kakulangan.
*/
export async function deductIngredients ({ tenant, branch, need, order, user }) {
  if (!need.size) return []
  const items = await InventoryItem.find({ tenant, _id: { $in: [...need.keys()] }, isActive: true })
  const out = []
  for (const inv of items) {
    out.push(await applyMovement({
      tenant, branch, item: inv, type: 'Sale', quantity: need.get(String(inv._id)),
      order, user, allowNegative: true, reason: `Order #${order.orderNumber ?? ''}`.trim()
    }))
  }
  return out
}

/*
| Ibalik ang lahat ng nabawas na sangkap ng isang order (kapag void).
| Kinukuwenta mula sa transaction records kaya tama kahit nadagdagan
| ang order pagkatapos.
*/
export async function restoreIngredients ({ tenant, branch, order, user, reason }) {
  return syncIngredients({ tenant, branch, order, need: new Map(), user, reason: reason || `Void Order #${order.orderNumber}` })
}

/*
| I-adjust ang nabawas na sangkap ng order para tumugma sa `need`
| (Map itemId → qty). Ginagamit sa edit: dagdag = Sale, bawas = Void.
*/
export async function syncIngredients ({ tenant, branch, order, need, user, reason }) {
  const rows = await InventoryTransaction.aggregate([
    { $match: { tenant, branch, order: order._id, type: { $in: ['Sale', 'Void'] } } },
    {
      $group: {
        _id: '$item',
        net: { $sum: { $cond: [{ $eq: ['$type', 'Sale'] }, '$quantity', { $multiply: ['$quantity', -1] }] } },
        cost: { $last: '$unitCost' }
      }
    }
  ])
  const current = new Map(rows.map(r => [String(r._id), r]))
  const ids = new Set([...current.keys(), ...need.keys()])
  const active = new Set((await InventoryItem.find({ tenant, _id: { $in: [...need.keys()] }, isActive: true }).select('_id').lean())
    .map(i => String(i._id)))

  for (const id of ids) {
    const have = roundQty(current.get(id)?.net || 0)
    const want = active.has(id) ? roundQty(need.get(id) || 0) : (need.has(id) ? have : 0)
    const delta = roundQty(want - have)
    if (delta > 0) {
      await applyMovement({ tenant, branch, item: id, type: 'Sale', quantity: delta, order: order._id, user, allowNegative: true, reason })
    } else if (delta < 0) {
      await applyMovement({ tenant, branch, item: id, type: 'Void', quantity: -delta, unitCost: current.get(id)?.cost, order: order._id, user, reason })
    }
  }
}

/*
|--------------------------------------------------------------------------
| MENU STOCK (servings)
|--------------------------------------------------------------------------
| Atomic na pagbawas sa branchOverrides.$.stock. Kapag may kulang,
| ibinabalik ang mga nauna nang nabawas at nag-e-error.
*/
export async function reservePortions ({ tenant, branch, lines, menuItems, force = false }) {
  const done = []
  try {
    for (const line of lines) {
      const m = menuItems.get(String(line.menuItem))
      if (!m || m.stockAt(branch) === null) continue
      if (force) {
        // Offline na benta: naibenta na, kaya bawasan kahit kulang (hanggang 0)
        const after = await MenuItem.findOneAndUpdate(
          { _id: m._id, tenant, branchOverrides: { $elemMatch: { branch, stock: { $ne: null } } } },
          { $inc: { 'branchOverrides.$.stock': -line.quantity } },
          { returnDocument: 'after' }
        )
        const left = after?.stockAt(branch)
        if (left !== null && left !== undefined && left < 0) {
          await MenuItem.updateOne(
            { _id: m._id, tenant, branchOverrides: { $elemMatch: { branch, stock: { $lt: 0 } } } },
            { $set: { 'branchOverrides.$.stock': 0 } }
          )
          // Bahagi lang ang nabawas: huwag nang ibalik kapag na-void (hindi alam ang eksakto)
          continue
        }
        if (after) {
          line.stockDeducted = true
          done.push(line)
        }
        continue
      }
      const r = await MenuItem.updateOne(
        {
          _id: m._id,
          tenant,
          branchOverrides: { $elemMatch: { branch, stock: { $gte: line.quantity } } }
        },
        { $inc: { 'branchOverrides.$.stock': -line.quantity } }
      )
      if (!r.modifiedCount) {
        const fresh = await MenuItem.findById(m._id)
        throw badRequest(`Kulang na ang ${m.name}: ${fresh?.stockAt(branch) ?? 0} na lang.`)
      }
      line.stockDeducted = true
      done.push(line)
    }
  } catch (err) {
    await releasePortions({ tenant, branch, lines: done })
    throw err
  }
}

export async function releasePortions ({ tenant, branch, lines }) {
  for (const line of lines) {
    if (!line.stockDeducted) continue
    // Ibalik lang kung may bilang pa (kung na-reset na sa "walang limit", hayaan)
    await MenuItem.updateOne(
      { _id: line.menuItem, tenant, branchOverrides: { $elemMatch: { branch, stock: { $ne: null } } } },
      { $inc: { 'branchOverrides.$.stock': line.quantity } }
    )
    line.stockDeducted = false
  }
}
