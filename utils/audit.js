import AuditLog from '../models/AuditLog.js'
import { toBusinessDate } from './dates.js'

// Hindi dapat bumagsak ang aksyon dahil lang hindi naitala ang audit
export async function audit (req, data) {
  try {
    await AuditLog.create({
      tenant: req.tenantId,
      branch: req.branchId ?? null,
      user: req.user?._id ?? null,
      impersonatedBy: req.impersonatedBy || null,
      businessDate: toBusinessDate(),
      ...data
    })
  } catch (err) {
    console.error('Audit log failed', data?.action, err)
  }
}
