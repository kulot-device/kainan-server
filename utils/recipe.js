import mongoose from 'mongoose'
import InventoryItem from '../models/InventoryItem.js'
import { badRequest } from './http.js'

/*
| Linisin ang recipe: dapat galing sa parehong tenant ang mga sangkap.
*/
export async function cleanRecipe (scope, recipe) {
  const list = (Array.isArray(recipe) ? recipe : [])
    .filter(r => r && mongoose.isValidObjectId(r.item) && Number(r.quantity) > 0)
  if (!list.length) return []
  const ids = [...new Set(list.map(r => String(r.item)))]
  if (ids.length > 30) throw badRequest('Masyadong maraming sangkap sa recipe.')
  const rows = await InventoryItem.find({ ...scope, _id: { $in: ids } }).select('_id').lean()
  const ok = new Set(rows.map(r => String(r._id)))
  const merged = new Map()
  for (const r of list) {
    if (!ok.has(String(r.item))) throw badRequest('May sangkap sa recipe na hindi nahanap.')
    merged.set(String(r.item), (merged.get(String(r.item)) || 0) + Number(r.quantity))
  }
  return [...merged].map(([item, quantity]) => ({ item, quantity }))
}
