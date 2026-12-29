import Category from '../models/Category.js'
import MenuItem from '../models/MenuItem.js'
import AddOn from '../models/AddOn.js'
import InventoryItem from '../models/InventoryItem.js'
import { getPreset, PRESET_INVENTORY, DEFAULT_BUSINESS_TYPE } from '../presets/index.js'

/*
| I-seed ang sample categories, add-ons at menu ng isang preset
| para sa isang tenant. Hindi nito binubura ang existing data;
| nilalaktawan ang categories/add-ons na may kaparehong pangalan.
*/
export async function applyPresetMenu (tenantId, businessType, { session } = {}) {
  const preset = getPreset(businessType)
  const invPreset = PRESET_INVENTORY[businessType] || PRESET_INVENTORY[DEFAULT_BUSINESS_TYPE]
  const opts = session ? { session } : {}

  // 1. Inventory items (laktawan ang may kaparehong pangalan)
  const existingInv = await InventoryItem.find({ tenant: tenantId }, null, opts)
  const invByName = new Map(existingInv.map(i => [i.name.toLowerCase(), i]))
  let invCount = 0
  for (const it of invPreset.items) {
    if (invByName.has(it.name.toLowerCase())) continue
    const [doc] = await InventoryItem.create([{ tenant: tenantId, ...it }], opts)
    invByName.set(it.name.toLowerCase(), doc)
    invCount++
  }
  const toRecipe = obj => Object.entries(obj || {})
    .map(([name, quantity]) => ({ item: invByName.get(name.toLowerCase())?._id, quantity }))
    .filter(r => r.item)

  const existingAddOns = await AddOn.find({ tenant: tenantId }, null, opts)
  const addOnByName = new Map(existingAddOns.map(a => [a.name.toLowerCase(), a]))

  let sort = existingAddOns.length
  for (const a of preset.addOns) {
    if (addOnByName.has(a.name.toLowerCase())) continue
    const [doc] = await AddOn.create([{
      tenant: tenantId, ...a, sortOrder: sort++, recipe: toRecipe(invPreset.addOnRecipes[a.name])
    }], opts)
    addOnByName.set(a.name.toLowerCase(), doc)
  }

  const existingCats = await Category.find({ tenant: tenantId }, null, opts)
  const catNames = new Set(existingCats.map(c => c.name.toLowerCase()))

  let catSort = existingCats.length
  let itemCount = 0
  for (const c of preset.categories) {
    if (catNames.has(c.name.toLowerCase())) continue
    const [cat] = await Category.create(
      [{ tenant: tenantId, name: c.name, icon: c.icon || '', sortOrder: catSort++ }],
      opts
    )
    const items = c.items.map((item, i) => ({
      tenant: tenantId,
      category: cat._id,
      name: item.name,
      price: item.price,
      sortOrder: i,
      recipe: toRecipe(invPreset.recipes[item.name]),
      trackStock: invPreset.trackStockCategories.includes(c.name),
      // `addOns: []` sa preset = walang add-ons
      allowAddOns: !(Array.isArray(item.addOns) && item.addOns.length === 0),
      addOns: (item.addOns || [])
        .map(n => addOnByName.get(n.toLowerCase())?._id)
        .filter(Boolean)
    }))
    await MenuItem.insertMany(items, opts)
    itemCount += items.length
  }

  return { categories: catSort - existingCats.length, items: itemCount, inventoryItems: invCount }
}
