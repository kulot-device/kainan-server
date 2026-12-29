/*
| Gawing malinaw na Tagalog ang Mongoose ValidationError
| (hal. "Masyadong mahaba ang Posisyon (hanggang 40 letra).").
*/
const LABELS = {
  name: 'Pangalan', position: 'Posisyon', code: 'Code', contactNumber: 'Contact number',
  description: 'Description', remarks: 'Remarks', notes: 'Note', customerName: 'Pangalan ng customer',
  address: 'Address', tagline: 'Tagline', unit: 'Unit', category: 'Category', reason: 'Dahilan',
  username: 'Username', receiptFooter: 'Footer ng resibo', icon: 'Icon', reference: 'Reference no.',
  amount: 'Halaga', price: 'Presyo', quantity: 'Dami', dailyRate: 'Daily rate', tableCount: 'Bilang ng mesa',
  unitCost: 'Presyo kada unit', minimumStock: 'Minimum stock', date: 'Petsa', status: 'Status'
}
const label = path => LABELS[String(path).split('.').pop()] || path

export function friendlyValidation (err) {
  const e = Object.values(err.errors || {})[0]
  if (!e) return 'Invalid na data.'
  const f = label(e.path)
  const p = e.properties || {}
  switch (e.kind) {
    case 'maxlength': return `Masyadong mahaba ang ${f} (hanggang ${p.maxlength} letra).`
    case 'minlength': return `Masyadong maikli ang ${f} (hindi bababa sa ${p.minlength} letra).`
    case 'required': return `Ilagay ang ${f}.`
    case 'min': return `Masyadong maliit ang ${f} (hindi bababa sa ${p.min}).`
    case 'max': return `Masyadong malaki ang ${f} (hanggang ${p.max}).`
    case 'enum': return `Invalid na ${f}.`
    case 'regexp': return `Mali ang format ng ${f}.`
    case 'Number': case 'Date': case 'ObjectId': case 'Boolean': return `Invalid na ${f}.`
    default: return e.message && !/Path `/.test(e.message) ? e.message : `Invalid na ${f}.`
  }
}
