import mongoose from 'mongoose'

/*
|--------------------------------------------------------------------------
| tenantScoped plugin
|--------------------------------------------------------------------------
| Lahat ng data ay naka-tali sa isang Tenant (negosyo).
| Hindi na kailangang ulit-ulitin ang `tenant` field sa bawat model.
| Laging i-filter ng controllers ang queries gamit ang req.tenantId.
*/
export function tenantScoped (schema) {
  schema.add({
    tenant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Tenant',
      required: true,
      index: true
    }
  })
}

/*
| Para sa data na hiwalay kada negosyo ng tindahan (branch, menu, sangkap).
| null o wala = ang pangunahing negosyo (ang Tenant mismo).
*/
export function businessScoped (schema) {
  schema.add({
    business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', default: null }
  })
}

/*
| Para sa data na naka-tali rin sa isang Branch (orders, expenses...)
*/
export function branchScoped (schema) {
  schema.add({
    branch: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Branch',
      required: true,
      index: true
    }
  })
}
