import { Router } from 'express'
import Tenant, { ORDER_TYPES } from '../models/Tenant.js'
import { knownShop, protect, requireRole } from '../middleware/auth.js'
import { publicShop, publicTenant } from './auth.js'
import { applyPresetMenu } from '../utils/applyPreset.js'
import { BUSINESS_TYPES, getPreset } from '../presets/index.js'
import { badRequest } from '../utils/http.js'

const router = Router()
router.use(protect)

router.get('/', (req, res) => res.json(publicTenant(req.tenant)))

router.put('/', knownShop, requireRole('Owner'), async (req, res) => {
  const b = req.body || {}
  // Ang negosyo ng kasalukuyang branch (Tenant o Business; magkapareho ang fields)
  const t = req.shop

  if (b.name !== undefined) {
    if (String(b.name).trim().length < 2) throw badRequest('Ilagay ang pangalan ng negosyo.')
    t.name = String(b.name).trim()
  }
  if (b.tagline !== undefined) t.tagline = String(b.tagline).trim()
  if (b.themeColor !== undefined) {
    if (!/^#[0-9a-f]{6}$/i.test(b.themeColor)) throw badRequest('Invalid na kulay.')
    t.themeColor = b.themeColor
  }
  if (b.businessType !== undefined) {
    if (!BUSINESS_TYPES.includes(b.businessType)) throw badRequest('Invalid na business type.')
    t.businessType = b.businessType
  }

  const s = b.settings || {}
  for (const k of ['payFirst', 'useTables', 'kitchenEnabled', 'inventoryEnabled', 'blockOnLowIngredients', 'blindCashCount']) {
    if (s[k] !== undefined) t.settings[k] = !!s[k]
  }
  if (s.orderTypes !== undefined) {
    const types = (Array.isArray(s.orderTypes) ? s.orderTypes : []).filter(x => ORDER_TYPES.includes(x))
    if (!types.length) throw badRequest('Pumili ng kahit isang order type.')
    t.settings.orderTypes = [...new Set(types)]
  }
  if (s.defaultOrderType !== undefined) t.settings.defaultOrderType = s.defaultOrderType
  if (!t.settings.orderTypes.includes(t.settings.defaultOrderType)) {
    t.settings.defaultOrderType = t.settings.orderTypes[0]
  }
  for (const k of ['paymentMethods', 'expenseCategories']) {
    if (s[k] !== undefined) {
      const list = (Array.isArray(s[k]) ? s[k] : []).map(x => String(x).trim()).filter(Boolean)
      if (!list.length) throw badRequest('Hindi pwedeng walang laman ang listahan.')
      t.settings[k] = [...new Set(list)]
    }
  }
  if (s.currencySymbol !== undefined) t.settings.currencySymbol = String(s.currencySymbol).slice(0, 4)
  if (s.receiptFooter !== undefined) t.settings.receiptFooter = String(s.receiptFooter).slice(0, 200)

  await t.save()
  res.json(req.businessId ? publicShop(t) : publicTenant(t))
})

// I-import ang sample menu ng isang preset (hindi binubura ang existing)
router.post('/import-preset', knownShop, requireRole('Owner'), async (req, res) => {
  const type = req.body?.businessType || req.shop.businessType
  if (!BUSINESS_TYPES.includes(type)) throw badRequest('Invalid na business type.')
  const result = await applyPresetMenu(req.tenantId, type, { business: req.businessId })
  res.json({ ...result, preset: getPreset(type).label })
})

export default router
