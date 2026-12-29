import mongoose from 'mongoose'
import { businessScoped, tenantScoped } from './plugins.js'

const priceByTypeSchema = new mongoose.Schema(
  {
    // null = gamitin ang base na `price`
    dineIn: { type: Number, default: null, min: 0 },
    takeOut: { type: Number, default: null, min: 0 },
    delivery: { type: Number, default: null, min: 0 }
  },
  { _id: false }
)

/*
| Per-branch override: pwedeng iba ang presyo o naka-"Ubos na"
| ang isang item sa isang branch lang.
*/
const branchOverrideSchema = new mongoose.Schema(
  {
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    price: { type: Number, default: null, min: 0 },
    isAvailable: { type: Boolean, default: true },
    // Bilang ng servings na natitira (kapag trackStock).
    // null = hindi pa nabibilang ngayon → walang limit
    stock: { type: Number, default: null }
  },
  { _id: false }
)

/*
| Recipe: gaano karaming sangkap ang nababawas sa bawat 1 order.
| hal. Special Lomi = 0.15 kg Lomi Noodles + 1 pc Itlog
*/
export const recipeLineSchema = new mongoose.Schema(
  {
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryItem', required: true },
    quantity: { type: Number, required: true, min: 0.000001 }
  },
  { _id: false }
)

const menuItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '', trim: true },

    category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },

    price: { type: Number, required: true, min: 0 },
    prices: { type: priceByTypeSchema, default: () => ({}) },

    // false = walang add-ons ang item na ito (hal. drinks)
    allowAddOns: { type: Boolean, default: true },

    // Mga add-on na pwedeng idagdag dito (empty = lahat ng add-ons)
    addOns: [{ type: mongoose.Schema.Types.ObjectId, ref: 'AddOn' }],

    branchOverrides: { type: [branchOverrideSchema], default: [] },

    // Menu stock: bilangin ang servings kada branch (hal. ulam sa karinderia)
    trackStock: { type: Boolean, default: false },

    recipe: { type: [recipeLineSchema], default: [] },

    isAvailable: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 }
  },
  { timestamps: true }
)

menuItemSchema.plugin(tenantScoped)
menuItemSchema.plugin(businessScoped)
menuItemSchema.index({ tenant: 1, category: 1, sortOrder: 1 })

const TYPE_KEY = { 'Dine-In': 'dineIn', 'Take-Out': 'takeOut', Delivery: 'delivery' }

/*
| Tamang presyo base sa branch at order type.
| Priority: branch override > per-order-type price > base price
*/
menuItemSchema.methods.resolvePrice = function (branchId, orderType) {
  const override = this.branchOverrides.find(o => String(o.branch) === String(branchId))
  if (override && override.price !== null && override.price !== undefined) {
    return override.price
  }
  const key = TYPE_KEY[orderType]
  const typed = key ? this.prices?.[key] : null
  if (typed !== null && typed !== undefined) return typed
  return this.price
}

// Natitirang servings sa branch (null = walang bilang / walang limit)
menuItemSchema.methods.stockAt = function (branchId) {
  if (!this.trackStock) return null
  const override = this.branchOverrides.find(o => String(o.branch) === String(branchId))
  return override && override.stock !== null && override.stock !== undefined ? override.stock : null
}

menuItemSchema.methods.isAvailableAt = function (branchId) {
  if (!this.isAvailable) return false
  const override = this.branchOverrides.find(o => String(o.branch) === String(branchId))
  if (override && override.isAvailable === false) return false
  const stock = this.stockAt(branchId)
  return stock === null || stock > 0
}

export default mongoose.model('MenuItem', menuItemSchema)
