export class HttpError extends Error {
  constructor (status, message, details) {
    super(message)
    this.status = status
    this.details = details
  }
}

export const badRequest = (msg, details) => new HttpError(400, msg, details)
export const notFound = (msg = 'Hindi nahanap.') => new HttpError(404, msg)
export const forbidden = (msg = 'Wala kang access dito.') => new HttpError(403, msg)

export const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100

// Kunin lang ang mga pinapayagang fields mula sa body
export function pick (obj, keys) {
  const out = {}
  for (const k of keys) {
    if (obj && obj[k] !== undefined) out[k] = obj[k]
  }
  return out
}

export function slugify (s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
}
