import { badRequest, round2 } from './http.js'
import { cleanRecipe } from './recipe.js'

/*
| Mga laki at pagpipilian ng menu item.
|  sizes:   [{ _id, name, price, recipe }]        hal. 12oz ₱100, 16oz ₱120
|  options: [{ name, required, choices: [{ name, price }] }]
|           isa ang pinipili kada grupo, hal. Timpla: Hot o Iced
*/
export const MAX_SIZES = 10
export const MAX_GROUPS = 8
export const MAX_CHOICES = 15
const MAX_NAME = 40
const MAX_PRICE = 1000000

const text = v => String(v ?? '').replace(/\s+/g, ' ').trim()
const list = v => (Array.isArray(v) ? v : [])

// Ang mga simbolong ito ang panghiwalay sa Excel template
function nameOf (v, what, seen) {
  const name = text(v)
  if (!name) throw badRequest(`Ilagay ang pangalan ng ${what}.`)
  if (name.length > MAX_NAME) throw badRequest(`Hanggang ${MAX_NAME} letra lang ang pangalan ng ${what}.`)
  if (/[;:,=*]/.test(name)) throw badRequest(`Bawal ang ; : , = * sa pangalan ng ${what}: ${name}`)
  if (seen.has(name.toLowerCase())) throw badRequest(`Doble ang ${what}: ${name}`)
  seen.add(name.toLowerCase())
  return name
}

function priceOf (v, name) {
  const n = v === '' || v === null || v === undefined ? NaN : Number(v)
  if (!(n >= 0 && n <= MAX_PRICE)) throw badRequest(`Invalid na presyo ng ${name}.`)
  return round2(n)
}

// `current` = kasalukuyang sizes ng item. Pinapanatili ang _id para tumugma ang mga dating order.
export async function cleanSizes (scope, sizes, current = []) {
  if (list(sizes).length > MAX_SIZES) throw badRequest(`Hanggang ${MAX_SIZES} laki lang kada item.`)
  const ids = new Set(current.map(s => String(s._id)))
  const seen = new Set()
  const out = []
  for (const s of list(sizes)) {
    const name = nameOf(s?.name, 'laki', seen)
    const keep = ids.delete(String(s._id))
    out.push({ ...(keep ? { _id: s._id } : {}), name, price: priceOf(s.price, name), recipe: await cleanRecipe(scope, s.recipe) })
  }
  return out
}

export function cleanOptions (options) {
  if (list(options).length > MAX_GROUPS) throw badRequest(`Hanggang ${MAX_GROUPS} pagpipilian lang kada item.`)
  const groups = new Set()
  return list(options).map(g => {
    const name = nameOf(g?.name, 'pagpipilian', groups)
    const choices = list(g.choices)
    if (!choices.length) throw badRequest(`Maglagay ng pagpipilian sa ${name}.`)
    if (choices.length > MAX_CHOICES) throw badRequest(`Hanggang ${MAX_CHOICES} lang ang pagpipilian sa ${name}.`)
    const seen = new Set()
    return {
      name,
      required: !!g.required,
      choices: choices.map(c => {
        const n = nameOf(c?.name, `pagpipilian sa ${name}`, seen)
        return { name: n, price: priceOf(c.price || 0, n) }
      })
    }
  })
}

// Batayang presyo ng item na may laki = ang pinakamababa
export const lowestPrice = sizes => Math.min(...sizes.map(s => s.price))

export const optionText = o => `${o.group}: ${o.choice}`

/*
| Suriin ang piniling laki at pagpipilian ng isang order line.
| offline = naibenta na, kaya hindi na hinaharang kahit nagbago na ang menu.
*/
export function resolveChoices (m, raw, { offline = false } = {}) {
  const size = raw.size ? m.sizes.find(s => String(s._id) === String(raw.size)) : null
  if (!offline) {
    if (m.sizes.length && !raw.size) throw badRequest(`Pumili ng laki ng ${m.name}. I-refresh ang POS kung walang mapili.`)
    if (raw.size && !size) throw badRequest(`Nagbago ang mga laki ng ${m.name}. I-refresh ang POS.`)
  }

  const picks = new Map(list(raw.options).slice(0, MAX_GROUPS)
    .map(o => [text(o?.group).slice(0, MAX_NAME), text(o?.choice).slice(0, MAX_NAME)])
    .filter(([g, c]) => g && c))
  const options = []
  for (const g of m.options) {
    const picked = picks.get(g.name)
    picks.delete(g.name)
    if (!picked) {
      if (g.required && !offline) throw badRequest(`Pumili ng ${g.name} para sa ${m.name}.`)
      continue
    }
    const choice = g.choices.find(c => c.name === picked)
    if (!choice && !offline) throw badRequest(`Nagbago ang pagpipilian ng ${m.name}. I-refresh ang POS.`)
    options.push({ group: g.name, choice: picked, price: choice?.price || 0 })
  }
  if (picks.size && !offline) throw badRequest(`Nagbago ang pagpipilian ng ${m.name}. I-refresh ang POS.`)
  for (const [group, choice] of picks) options.push({ group, choice, price: 0 })

  return { size, options }
}
