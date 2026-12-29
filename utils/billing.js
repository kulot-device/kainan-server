import { getSetting } from '../models/PlatformSetting.js'
import { toBusinessDate, addMonths, daysBetween } from './dates.js'

// Monthly fee ng mga tindahang walang sariling fee (0 = hindi naka-set)
export const defaultFeeOf = settings => Number(settings?.defaultMonthlyFee) || 0
export const defaultMonthlyFee = async () => defaultFeeOf(await getSetting('billing'))

/*
| Hanggang kailan bayad ang tindahan at ilang araw pa.
| Trial → trialEndsAt; kung hindi → subscriptionEndsAt.
*/
export function dueInfo (t, defaultFee = 0, today = toBusinessDate()) {
  const monthlyFee = t.monthlyFee || defaultFee
  const status = t.status || 'Active'
  const dueDate = status === 'Trial' ? (t.trialEndsAt || t.subscriptionEndsAt || null) : (t.subscriptionEndsAt || null)
  return {
    status,
    plan: t.plan || 'Basic',
    monthlyFee,
    // Mga dagdag na branch at negosyo
    extraFee: t.extraFee || 0,
    totalFee: Math.round((monthlyFee + (t.extraFee || 0)) * 100) / 100,
    trialEndsAt: t.trialEndsAt || null,
    subscriptionEndsAt: t.subscriptionEndsAt || null,
    dueDate,
    daysLeft: dueDate ? daysBetween(today, dueDate) : null
  }
}

/*
| Bagong "bayad hanggang" kapag na-verify ang n buwang bayad.
| Nagsisimula sa pinakahuli sa: ngayon, kasalukuyang subscription,
| at (kung Trial) sa natitirang trial — hindi nasasayang ang araw na bayad na.
*/
export function extendedEnd (t, months, today = toBusinessDate()) {
  const candidates = [today, t.subscriptionEndsAt]
  if ((t.status || 'Active') === 'Trial') candidates.push(t.trialEndsAt)
  const base = candidates.filter(Boolean).sort().at(-1)
  return addMonths(base, months)
}
