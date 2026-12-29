import mongoose from 'mongoose'
import Category from '../models/Category.js'
import MenuItem from '../models/MenuItem.js'
import AddOn from '../models/AddOn.js'
import { badRequest, round2 } from './http.js'
import { cleanOptions, cleanSizes, lowestPrice } from './variants.js'

/*
| Maramihang import ng menu mula sa Excel template.
| - Ang client ang nagbabasa ng file; dito ang lahat ng pagsusuri.
| - Kapareho = magkaparehong category + pangalan (hindi pansin ang laki ng letra),
|   kaya ligtas ulitin ang import ng parehong file.
| - Blangkong opsyonal na column = default sa bagong item, walang pagbabago sa dati.
| - Kapag may kahit isang mali, walang mase-save.
*/
const MAX_ITEMS = 1000
const MAX_ADDONS = 200
const MAX_NAME = 80
const MAX_PRICE = 1000000

const text = v => String(v ?? '').replace(/\s+/g, ' ').trim()
const key = v => text(v).toLowerCase()
const itemKey = (cat, name) => `${key(cat)}\n${key(name)}`

// '' → null; "₱1,250.00" → 1250; hindi mabasa → NaN
function money (v) {
  const s = text(v).replace(/^(₱|php|p)\s*/i, '').replace(/,(?=\d{3}(\D|$))/g, '')
  if (s === '') return null
  const n = /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN
  return n <= MAX_PRICE ? round2(n) : NaN
}

const YES = new Set(['oo', 'yes', 'y', 'true', '1', 'available', 'meron', 'x', '✓'])
const NO = new Set(['hindi', 'no', 'n', 'false', '0', 'wala', 'ubos', 'ubos na'])
function yesNo (v) {
  const s = key(v)
  if (s === '') return null
  return YES.has(s) ? true : NO.has(s) ? false : undefined
}

const PRICE_COLS = [['dineIn', 'Presyo Dine-In'], ['takeOut', 'Presyo Take-Out'], ['delivery', 'Presyo Delivery']]
const NONE = ['wala', 'none', 'hindi', 'no']

/*
| "12oz=100; 16oz=120"            → mga laki
| "Timpla*: Hot, Iced; Gatas: Fresh, Oat=30" → mga pagpipilian (* = kailangang pumili)
*/
const splitOn = (s, re) => s.split(re).map(text).filter(Boolean)
function namePrice (s) {
  const at = s.lastIndexOf('=')
  return at < 0 ? { name: text(s), price: null } : { name: text(s.slice(0, at)), price: money(s.slice(at + 1)) }
}
async function readSizes (scope, v) {
  if (key(v) === '') return null
  if (NONE.includes(key(v))) return []
  const sizes = splitOn(String(v), /[;\n]/).map(namePrice)
  const bad = sizes.find(s => s.price === null || Number.isNaN(s.price))
  if (bad) throw badRequest(`Mga Laki: walang malinaw na presyo ang "${bad.name}". Halimbawa: 12oz=100; 16oz=120`)
  return cleanSizes(scope, sizes)
}
function readOptions (v) {
  if (key(v) === '') return null
  if (NONE.includes(key(v))) return []
  return cleanOptions(splitOn(String(v), /[;\n]/).map(g => {
    const at = g.indexOf(':')
    if (at < 0) throw badRequest(`Pagpipilian: kulang ng ":" ang "${g}". Halimbawa: Timpla*: Hot, Iced`)
    const name = text(g.slice(0, at))
    const choices = splitOn(g.slice(at + 1), ',').map(namePrice)
    const bad = choices.find(c => Number.isNaN(c.price))
    if (bad) throw badRequest(`Pagpipilian: hindi mabasa ang presyo ng "${bad.name}".`)
    return { name: name.replace(/\s*\*$/, ''), required: name.endsWith('*'), choices }
  }))
}
const sizesText = l => (l || []).map(s => `${s.name}=${s.price}`).join('; ')
const optionsText = l => (l || []).map(g => `${g.name}${g.required ? '*' : ''}: ${g.choices.map(c => c.name + (c.price ? `=${c.price}` : '')).join(', ')}`).join('; ')
// Mali sa isang cell = mali ng row, hindi ng buong import
async function cell (errors, fn) {
  try { return await fn() } catch (e) { if (!e.status) throw e; errors.push(e.message); return null }
}

const show = n => (n === null || n === undefined ? 'wala' : `₱${Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`)
const onOff = b => (b ? 'Oo' : 'Hindi')

export async function importMenu (scope, body = {}) {
  const rawItems = Array.isArray(body.items) ? body.items : []
  const rawAddOns = Array.isArray(body.addOns) ? body.addOns : []
  const update = body.mode !== 'skip'
  if (!rawItems.length && !rawAddOns.length) throw badRequest('Walang laman ang file. Punan muna ang Menu sheet.')
  if (rawItems.length > MAX_ITEMS) throw badRequest(`Hanggang ${MAX_ITEMS} items lang kada import.`)
  if (rawAddOns.length > MAX_ADDONS) throw badRequest(`Hanggang ${MAX_ADDONS} add-ons lang kada import.`)

  const [cats, items, addOns] = await Promise.all([
    Category.find(scope).sort({ sortOrder: 1 }).lean(),
    MenuItem.find(scope).lean(),
    AddOn.find(scope).lean()
  ])

  const catByKey = new Map(cats.map(c => [key(c.name), c]))
  const catName = new Map(cats.map(c => [String(c._id), c.name]))
  const itemByKey = new Map(items.map(i => [itemKey(catName.get(String(i.category)), i.name), i]))
  const elsewhere = new Map(items.map(i => [key(i.name), catName.get(String(i.category))]))
  // key → pangalan ng lahat ng add-on na pwedeng banggitin (dati + nasa file)
  const addOnNames = new Map(addOns.map(a => [key(a.name), a.name]))
  const addOnByKey = new Map(addOns.map(a => [key(a.name), a]))
  const addOnNameById = new Map(addOns.map(a => [String(a._id), a.name]))

  const rowNo = (r, i) => (Number.isInteger(r?.row) && r.row > 0 ? r.row : i + 2)

  /* ------------------------- ADD-ONS ------------------------- */
  const seenAddOns = new Map()
  const addOnRows = rawAddOns.map((r, i) => {
    const row = rowNo(r, i)
    const errors = []
    const changes = []
    const name = text(r?.name)
    const price = money(r?.price)
    const available = yesNo(r?.available)
    if (!name) errors.push('Walang pangalan ng add-on.')
    else if (name.length > MAX_NAME) errors.push(`Hanggang ${MAX_NAME} letra lang ang pangalan.`)
    if (price === null) errors.push('Walang presyo (0 kung libre).')
    else if (Number.isNaN(price)) errors.push(`Hindi mabasa ang presyo na "${text(r.price)}".`)
    if (available === undefined) errors.push(`Oo o Hindi lang sa Available, hindi "${text(r.available)}".`)
    const k = key(name)
    if (name && seenAddOns.has(k)) errors.push(`Doble: nasa row ${seenAddOns.get(k)} na ang add-on na ito.`)
    else if (name) { seenAddOns.set(k, row); if (!addOnNames.has(k)) addOnNames.set(k, name) }

    const old = addOnByKey.get(k)
    const set = {}
    if (old && !errors.length) {
      if (old.price !== price) { set.price = price; changes.push(`Presyo: ${show(old.price)} → ${show(price)}`) }
      if (available !== null && old.isAvailable !== available) { set.isAvailable = available; changes.push(`Available: ${onOff(available)}`) }
    }
    const status = errors.length ? 'error' : !old ? 'new' : !update ? 'skip' : changes.length ? 'update' : 'same'
    return { row, name, price, available, old, set, status, errors, warnings: [], changes }
  })

  /* -------------------------- ITEMS -------------------------- */
  // Blangko = null (walang binago); 'wala' = false; 'lahat' = []; iba pa = listahan ng key
  function readAddOns (v, errors) {
    const s = key(v)
    if (s === '') return null
    if (NONE.includes(s)) return false
    if (['lahat', 'all', 'oo', 'yes'].includes(s)) return []
    // Subukan muna nang buo, sakaling may kuwit ang mismong pangalan
    const raw = String(v)
    const parts = addOnNames.has(s) ? [s] : raw.split(/[;\n]/.test(raw) ? /[;\n]/ : ',').map(key).filter(Boolean)
    const unknown = parts.filter(p => !addOnNames.has(p))
    if (unknown.length) errors.push(`Wala sa Add-ons sheet: ${unknown.map(u => `"${u}"`).join(', ')}.`)
    return [...new Set(parts)]
  }

  const seen = new Map()
  const newCats = new Map()
  const itemRows = []
  for (const [i, r] of rawItems.entries()) {
    const row = rowNo(r, i)
    const errors = []
    const warnings = []
    const changes = []
    const category = text(r?.category)
    const name = text(r?.name)
    const description = text(r?.description)
    let price = money(r?.price)
    const sizes = await cell(errors, () => readSizes(scope, r?.sizes))
    const options = await cell(errors, () => readOptions(r?.options))
    const old = itemByKey.get(itemKey(category, name))
    // May laki: ang pinakamababa ang presyo, kaya pwedeng blangko ang Presyo
    const finalSizes = sizes ?? old?.sizes ?? []
    if (finalSizes.length && !Number.isNaN(price)) {
      const low = lowestPrice(finalSizes)
      if (price !== null && price !== low) warnings.push(`May laki ang item kaya ${show(low)} (pinakamababang laki) ang gagamiting presyo.`)
      price = low
    }

    if (!category) errors.push('Walang category.')
    else if (category.length > MAX_NAME) errors.push(`Hanggang ${MAX_NAME} letra lang ang category.`)
    if (!name) errors.push('Walang pangalan ng item.')
    else if (name.length > MAX_NAME) errors.push(`Hanggang ${MAX_NAME} letra lang ang pangalan.`)
    if (description.length > 300) errors.push('Hanggang 300 letra lang ang description.')
    if (price === null) errors.push('Walang presyo.')
    else if (Number.isNaN(price)) errors.push(`Hindi mabasa ang presyo na "${text(r.price)}".`)
    else if (price === 0) warnings.push('₱0 ang presyo.')

    const prices = {}
    for (const [f, label] of PRICE_COLS) {
      const p = money(r?.[f])
      if (Number.isNaN(p)) errors.push(`Hindi mabasa ang ${label} na "${text(r[f])}".`)
      else if (p !== null) prices[f] = p
    }
    const available = yesNo(r?.available)
    if (available === undefined) errors.push(`Oo o Hindi lang sa Available, hindi "${text(r.available)}".`)
    const trackStock = yesNo(r?.trackStock)
    if (trackStock === undefined) errors.push(`Oo o Hindi lang sa Bilangin ang servings, hindi "${text(r.trackStock)}".`)
    const picks = readAddOns(r?.addOns, errors)

    const k = itemKey(category, name)
    if (category && name) {
      if (seen.has(k)) errors.push(`Doble: nasa row ${seen.get(k)} na ang item na ito.`)
      else seen.set(k, row)
    }

    const set = {}
    if (old && !errors.length) {
      if (old.price !== price) { set.price = price; changes.push(`Presyo: ${show(old.price)} → ${show(price)}`) }
      for (const [f, label] of PRICE_COLS) {
        if (prices[f] === undefined || prices[f] === (old.prices?.[f] ?? null)) continue
        set[`prices.${f}`] = prices[f]
        changes.push(`${label}: ${show(old.prices?.[f])} → ${show(prices[f])}`)
      }
      if (sizes && sizesText(sizes) !== sizesText(old.sizes)) {
        // Kapareho ang pangalan ng laki: panatilihin ang _id at recipe
        const before = new Map((old.sizes || []).map(s => [key(s.name), s]))
        set.sizes = sizes.map(s => {
          const o = before.get(key(s.name))
          return o ? { ...s, _id: o._id, recipe: o.recipe } : { ...s, _id: new mongoose.Types.ObjectId() }
        })
        changes.push(`Mga Laki: ${sizesText(sizes) || 'wala'}`)
      }
      if (options && optionsText(options) !== optionsText(old.options)) {
        set.options = options
        changes.push(`Pagpipilian: ${optionsText(options) || 'wala'}`)
      }
      if (description && description !== old.description) { set.description = description; changes.push('Description') }
      if (available !== null && old.isAvailable !== available) { set.isAvailable = available; changes.push(`Available: ${onOff(available)}`) }
      if (trackStock !== null && Boolean(old.trackStock) !== trackStock) { set.trackStock = trackStock; changes.push(`Bilangin ang servings: ${onOff(trackStock)}`) }
      if (picks !== null) {
        const oldAllow = old.allowAddOns !== false
        const oldKeys = (old.addOns || []).map(id => key(addOnNameById.get(String(id)))).filter(Boolean).sort().join('\n')
        const allow = picks !== false
        if (allow !== oldAllow || (allow && [...picks].sort().join('\n') !== oldKeys)) {
          set.allowAddOns = allow
          set.addOns = allow ? picks : []
          changes.push(`Add-ons: ${!allow ? 'wala' : picks.length ? picks.map(p => addOnNames.get(p)).join(', ') : 'lahat'}`)
        }
      }
    }
    if (!old && !errors.length && elsewhere.has(key(name))) {
      warnings.push(`May "${name}" na sa category na ${elsewhere.get(key(name))}. Magiging hiwalay na item ito.`)
    }
    const status = errors.length ? 'error' : !old ? 'new' : !update ? 'skip' : changes.length ? 'update' : 'same'
    if (status === 'new' && !catByKey.has(key(category)) && !newCats.has(key(category))) newCats.set(key(category), category)
    itemRows.push({ row, category, name, description, price, prices, sizes, options, available, trackStock, picks, old, set, status, errors, warnings, changes })
  }

  const count = (rows, s) => rows.filter(r => r.status === s).length
  const tally = rows => ({ new: count(rows, 'new'), update: count(rows, 'update'), same: count(rows, 'same'), skip: count(rows, 'skip'), error: count(rows, 'error') })
  const view = ({ row, category, name, price, status, errors, warnings, changes }) => ({ row, category, name, price, status, errors, warnings, changes })
  const result = {
    items: tally(itemRows),
    addOns: tally(addOnRows),
    newCategories: [...newCats.values()],
    rows: itemRows.map(view),
    addOnRows: addOnRows.map(view)
  }
  if (body.dryRun) return { dryRun: true, ...result }

  const bad = result.items.error + result.addOns.error
  if (bad) throw badRequest(`May ${bad} row na kailangang ayusin. Walang na-import.`, result)

  /* -------------------------- SAVE --------------------------- */
  // Add-ons at categories muna, dahil tinutukoy sila ng mga item.
  // Kung maputol sa gitna, ulitin lang ang import: hindi madodoble ang nagawa na.
  const addOnId = new Map(addOns.map(a => [key(a.name), a._id]))
  const freshAddOns = addOnRows.filter(r => r.status === 'new')
  const createdAddOns = await AddOn.insertMany(freshAddOns.map((r, i) => ({
    ...scope, name: r.name, price: r.price, isAvailable: r.available ?? true, sortOrder: addOns.length + i
  })))
  createdAddOns.forEach(a => addOnId.set(key(a.name), a._id))

  const catId = new Map(cats.map(c => [key(c.name), c._id]))
  const nextCat = Math.max(-1, ...cats.map(c => c.sortOrder)) + 1
  const createdCats = await Category.insertMany(result.newCategories.map((name, i) => ({ ...scope, name, sortOrder: nextCat + i })))
  createdCats.forEach(c => catId.set(key(c.name), c._id))

  const ids = picks => picks.map(p => addOnId.get(p))
  const nextSort = new Map()
  for (const i of items) nextSort.set(String(i.category), Math.max(nextSort.get(String(i.category)) ?? 0, i.sortOrder + 1))
  await MenuItem.insertMany(itemRows.filter(r => r.status === 'new').map(r => {
    const category = catId.get(key(r.category))
    const sortOrder = nextSort.get(String(category)) ?? 0
    nextSort.set(String(category), sortOrder + 1)
    return {
      ...scope,
      category,
      name: r.name,
      description: r.description,
      price: r.price,
      prices: r.prices,
      sizes: r.sizes || [],
      options: r.options || [],
      allowAddOns: r.picks !== false,
      addOns: r.picks ? ids(r.picks) : [],
      trackStock: r.trackStock ?? false,
      isAvailable: r.available ?? true,
      sortOrder
    }
  }))

  const ops = (rows, fix = s => s) => rows.filter(r => r.status === 'update')
    .map(r => ({ updateOne: { filter: { _id: r.old._id, ...scope }, update: { $set: fix(r.set) } } }))
  const addOnOps = ops(addOnRows)
  const itemOps = ops(itemRows, s => (s.addOns ? { ...s, addOns: ids(s.addOns) } : s))
  if (addOnOps.length) await AddOn.bulkWrite(addOnOps)
  if (itemOps.length) await MenuItem.bulkWrite(itemOps)

  return { items: result.items, addOns: result.addOns, newCategories: result.newCategories }
}
