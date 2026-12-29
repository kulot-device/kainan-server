import mongoose from 'mongoose'

/*
| Stock ng isang inventory item sa isang branch.
| Pwedeng maging negative kapag naka-off ang "harangin kapag kulang"
| (ibig sabihin, may nabenta na hindi pa nai-record ang stock in).
*/
const stockLevelSchema = new mongoose.Schema(
  {
    tenant: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    branch: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', required: true },
    item: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryItem', required: true },
    quantity: { type: Number, default: 0 },
    // null = gamitin ang minimumStock ng item
    minimumStock: { type: Number, default: null, min: 0 }
  },
  { timestamps: true }
)

stockLevelSchema.index({ tenant: 1, branch: 1, item: 1 }, { unique: true })

export default mongoose.model('StockLevel', stockLevelSchema)
