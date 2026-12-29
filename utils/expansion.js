import Tenant from '../models/Tenant.js'
import Branch from '../models/Branch.js'
import Business from '../models/Business.js'
import Category from '../models/Category.js'
import MenuItem from '../models/MenuItem.js'
import AddOn from '../models/AddOn.js'
import InventoryItem from '../models/InventoryItem.js'
import { getSetting } from '../models/PlatformSetting.js'
import { getPreset } from '../presets/index.js'
import { applyPresetMenu } from './applyPreset.js'
import { badRequest, notFound, round2 } from './http.js'

export const DEFAULT_EXTRA_FEE = 100

// Presyo kada buwan ng bawat dagdag na branch o negosyo (binabago ng Super Admin)
export async function extraFeeSetting () {
  const { fee } = await getSetting('expansion', {})
  return fee ?? DEFAULT_EXTRA_FEE
}

// Kabuuang dagdag ng tindahan = suma ng mga AKTIBONG branch na may extraFee
export async function syncExtraFee (tenantId) {
  const rows = await Branch.find({ tenant: tenantId, isActive: true, extraFee: { $gt: 0 } }).select('extraFee').lean()
  const extraFee = round2(rows.reduce((s, b) => s + b.extraFee, 0))
  await Tenant.updateOne({ _id: tenantId }, { extraFee })
  return extraFee
}

export const expansionLabel = r => r.kind === 'business'
  ? `Negosyo: ${r.data.businessName}`
  : `${r.kind === 'reactivate' ? 'Buksan ulit' : 'Branch'}: ${r.data.branchName}`

// Gawin ang inaprubahang hiling. Ibinabalik ang { business, branch }.
export async function fulfillExpansion (r) {
  const tenant = await Tenant.findById(r.tenant)
  if (!tenant) throw notFound('Wala na ang tindahang ito.')
  const d = r.data
  let business = null
  let branch

  try {
    if (r.kind === 'reactivate') {
      branch = await Branch.findOne({ _id: r.branch, tenant: tenant._id })
      if (!branch) throw badRequest('Wala na ang branch na ito. I-reject na lang ang hiling.')
      branch.isActive = true
      branch.extraFee = r.fee
      await branch.save()
      business = branch.business
    } else {
      if (r.kind === 'business') {
        const preset = getPreset(d.businessType)
        // Kuha sa pangunahing negosyo ang bayad, currency, atbp.; sa preset ang paraan ng serve
        business = await Business.create({
          tenant: tenant._id,
          name: d.businessName,
          businessType: d.businessType,
          themeColor: preset.themeColor,
          settings: { ...tenant.settings.toObject(), ...preset.settings }
        })
        if (d.withSampleMenu) await applyPresetMenu(tenant._id, d.businessType, { business: business._id })
      } else if (r.business && !await Business.exists({ _id: r.business, tenant: tenant._id })) {
        throw badRequest('Wala na ang negosyong ito. I-reject na lang ang hiling.')
      }
      branch = await Branch.create({
        tenant: tenant._id,
        business: business?._id ?? r.business ?? null,
        name: d.branchName,
        code: d.code,
        address: d.address,
        contactNumber: d.contactNumber,
        tableCount: d.tableCount,
        extraFee: r.fee
      })
      business = branch.business
    }
  } catch (err) {
    // Huwag mag-iwan ng negosyong walang branch
    if (r.kind === 'business' && business?._id && !branch) {
      const q = { tenant: tenant._id, business: business._id }
      await Promise.all([Business.deleteOne({ _id: business._id }), ...[Category, MenuItem, AddOn, InventoryItem].map(M => M.deleteMany(q))])
    }
    if (err?.code === 11000) throw badRequest(`May branch nang "${d.branchName}" ang negosyong ito.`)
    throw err
  }

  // Ang approval ang masusunod kaysa sa lumang limit
  const active = await Branch.countDocuments({ tenant: tenant._id, isActive: true })
  if (tenant.limits?.branches && active > tenant.limits.branches) {
    await Tenant.updateOne({ _id: tenant._id }, { 'limits.branches': active })
  }
  await syncExtraFee(tenant._id)
  return { business, branch }
}
