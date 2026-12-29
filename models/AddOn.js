import mongoose from 'mongoose'
import { businessScoped, tenantScoped } from './plugins.js'
import { recipeLineSchema } from './MenuItem.js'

const addOnSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    isAvailable: { type: Boolean, default: true },
    recipe: { type: [recipeLineSchema], default: [] },
    sortOrder: { type: Number, default: 0 }
  },
  { timestamps: true }
)

addOnSchema.plugin(tenantScoped)
addOnSchema.plugin(businessScoped)
addOnSchema.index({ tenant: 1, business: 1, name: 1 }, { unique: true })

export default mongoose.model('AddOn', addOnSchema)
