import mongoose from 'mongoose'
import { businessScoped, tenantScoped } from './plugins.js'

/*
| Master list ng sangkap / gamit (pang-lahat ng branch).
| Ang aktwal na stock ay nasa StockLevel (kada branch).
*/
export const INVENTORY_CATEGORIES = ['Sangkap', 'Packaging', 'Gamit']

const inventoryItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    category: { type: String, enum: INVENTORY_CATEGORIES, default: 'Sangkap' },
    // hal. kg, g, L, pcs, pack
    unit: { type: String, required: true, trim: true, default: 'pcs' },
    // Huling presyo ng bili kada unit (ginagamit sa food cost)
    unitCost: { type: Number, default: 0, min: 0 },
    // Default na minimum bago ma-flag na "Paubos na"
    minimumStock: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
)

inventoryItemSchema.plugin(tenantScoped)
inventoryItemSchema.plugin(businessScoped)
inventoryItemSchema.index({ tenant: 1, business: 1, name: 1 }, { unique: true })

export default mongoose.model('InventoryItem', inventoryItemSchema)
