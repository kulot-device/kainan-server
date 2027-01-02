import express from 'express'
import cors from 'cors'
import mongoose from 'mongoose'

import setupRoutes from './routes/setup.js'
import authRoutes from './routes/auth.js'
import tenantRoutes from './routes/tenant.js'
import branchRoutes from './routes/branches.js'
import userRoutes from './routes/users.js'
import menuRoutes from './routes/menu.js'
import orderRoutes from './routes/orders.js'
import expenseRoutes from './routes/expenses.js'
import advanceRoutes from './routes/advances.js'
import reportRoutes from './routes/reports.js'
import inventoryRoutes from './routes/inventory.js'
import cashRoutes from './routes/cash.js'
import auditRoutes from './routes/audit.js'
import historyRoutes from './routes/history.js'
import onboardingRoutes from './routes/onboarding.js'
import superadminRoutes from './routes/superadmin.js'
import noticeRoutes from './routes/notices.js'
import billingRoutes from './routes/billing.js'
import expansionRoutes from './routes/expansions.js'
import { usageMeter } from './utils/usage.js'
import { friendlyValidation } from './utils/validation.js'
import { employeesRouter, attendanceRouter } from './routes/employees.js'

export function createApp () {
  const app = express()

  app.use(usageMeter)

  const origins = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
  app.use(cors(origins.length ? { origin: origins } : {}))
  app.use(express.json({ limit: '1mb' }))

  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected' })
  })

  app.use('/api/setup', setupRoutes)
  app.use('/api/auth', authRoutes)
  app.use('/api/tenant', tenantRoutes)
  app.use('/api/branches', branchRoutes)
  app.use('/api/users', userRoutes)
  app.use('/api/menu', menuRoutes)
  app.use('/api/orders', orderRoutes)
  app.use('/api/expenses', expenseRoutes)
  app.use('/api/advances', advanceRoutes)
  app.use('/api/reports', reportRoutes)
  app.use('/api/inventory', inventoryRoutes)
  app.use('/api/cash', cashRoutes)
  app.use('/api/audit', auditRoutes)
  app.use('/api/history', historyRoutes)
  app.use('/api/onboarding', onboardingRoutes)
  app.use('/api/superadmin', superadminRoutes)
  app.use('/api/notices', noticeRoutes)
  app.use('/api/billing', billingRoutes)
  app.use('/api/expansions', expansionRoutes)
  app.use('/api/employees', employeesRouter)
  app.use('/api/attendance', attendanceRouter)

  app.use('/api', (req, res) => res.status(404).json({ message: 'Walang ganitong API endpoint.' }))

  // Error handler (Express 5: kusang nasasalo ang async errors)
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.status && err.status < 500) {
      return res.status(err.status).json({ message: err.message, details: err.details })
    }
    if (err.name === 'ValidationError') {
      return res.status(400).json({ message: friendlyValidation(err) })
    }
    if (err.name === 'CastError') {
      return res.status(400).json({ message: 'Invalid na ID o value.' })
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ message: 'Invalid na JSON.' })
    }
    console.error(err)
    res.status(500).json({ message: 'May error sa server. Subukan ulit.' })
  })

  return app
}
