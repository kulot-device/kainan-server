import mongoose from 'mongoose'
import { BUSINESS_TYPES } from '../presets/index.js'

const ORDER_TYPES = ['Dine-In', 'Take-Out', 'Delivery']
export const TENANT_STATUSES = ['Pending', 'Trial', 'Active', 'Suspended', 'Closed', 'Rejected']
// Bagong registration: approve o reject lang ang paraan para mapalitan
export const REGISTRATION_STATUSES = ['Pending', 'Rejected']
export const LOGIN_STATUSES = ['Trial', 'Active']
export const TENANT_PLANS = ['Trial', 'Basic', 'Standard', 'Premium']

export const canLogin = t => !!t && t.isActive !== false && LOGIN_STATUSES.includes(t.status || 'Active')

export const tenantSettingsSchema = new mongoose.Schema(
  {
    // Bayad muna bago ihanda (karinderia/burgeran style)
    // o bayad pagkatapos kumain (dine-in style)
    payFirst: { type: Boolean, default: false },

    // May table numbers ba sa POS
    useTables: { type: Boolean, default: true },

    // May hiwalay bang kitchen display
    kitchenEnabled: { type: Boolean, default: true },

    orderTypes: {
      type: [{ type: String, enum: ORDER_TYPES }],
      default: () => [...ORDER_TYPES]
    },

    defaultOrderType: { type: String, enum: ORDER_TYPES, default: 'Dine-In' },

    paymentMethods: {
      type: [String],
      default: () => ['Cash', 'GCash', 'Maya']
    },

    expenseCategories: {
      type: [String],
      default: () => ['Sangkap', 'Gamit', 'Kuryente/Tubig', 'Upa', 'Sahod', 'Iba pa']
    },

    // Inventory
    inventoryEnabled: { type: Boolean, default: true },
    // true = hindi tatanggapin ang order kapag kulang ang sangkap
    // false = tuloy ang benta; magiging negative ang stock (may babala)
    blockOnLowIngredients: { type: Boolean, default: false },

    // Cash: hindi makikita ng Cashier ang inaasahang cash bago magbilang
    blindCashCount: { type: Boolean, default: false },

    currencySymbol: { type: String, default: '₱' },

    receiptFooter: { type: String, default: 'Salamat po! Balik po kayo!' }
  },
  { _id: false }
)

const tenantSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },

    // Store code na ginagamit sa login (hal. "aling-nena")
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/
    },

    businessType: {
      type: String,
      enum: BUSINESS_TYPES,
      default: 'kainan'
    },

    tagline: { type: String, default: '', trim: true },

    themeColor: { type: String, default: '#b45309', trim: true },

    settings: { type: tenantSettingsSchema, default: () => ({}) },

    isActive: { type: Boolean, default: true },

    /*
    | Platform (Super Admin)
    |  status: Trial / Active → nakakapag-login; ang iba → hindi
    |  Pending = bagong registration na hinihintay ang approval; Rejected = tinanggihan
    |  Ang mga petsa ay YYYY-MM-DD (Asia/Manila). Paalala lang ang expiry;
    |  hindi ito kusang naglo-lock.
    */
    status: { type: String, enum: TENANT_STATUSES, default: 'Active', index: true },
    plan: { type: String, enum: TENANT_PLANS, default: 'Basic' },
    rejectReason: { type: String, default: '', maxlength: 300 },
    trialEndsAt: { type: String, default: null },
    subscriptionEndsAt: { type: String, default: null },
    monthlyFee: { type: Number, default: 0, min: 0 },
    // Suma ng extraFee ng mga aktibong branch (utils/expansion.js ang nag-a-update)
    extraFee: { type: Number, default: 0, min: 0 },
    // 0 = walang limit
    limits: {
      branches: { type: Number, default: 0, min: 0 },
      users: { type: Number, default: 0, min: 0 }
    },
    contactNumber: { type: String, default: '', trim: true, maxlength: 40 },
    // Pangalan, username, numero o share link sa Messenger: dito kinakausap ang may-ari
    messengerId: { type: String, default: '', trim: true, maxlength: 60 },
    email: { type: String, default: '', trim: true, maxlength: 120 },
    notes: { type: String, default: '', maxlength: 1000 },
    // Mensaheng hindi maisasara ng tenant hangga't hindi tinatanggal ng Super Admin
    forcedMessage: { type: String, default: '', maxlength: 1000 },
    forcedAt: { type: Date, default: null }
  },
  { timestamps: true }
)

export { ORDER_TYPES }
export default mongoose.model('Tenant', tenantSchema)
