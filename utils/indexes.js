import Branch from '../models/Branch.js'
import Category from '../models/Category.js'
import AddOn from '../models/AddOn.js'
import InventoryItem from '../models/InventoryItem.js'

/*
| Dati, unique ang pangalan sa buong tindahan. Ngayon, sa loob lang ng isang
| negosyo (parehong pwedeng may "Inumin" ang lomihan at burgeran). Hindi
| nagbubura ng lumang index ang Mongoose, kaya dito ito tinatanggal,
| pagkatapos lang magawa ang bago. Index lang ito; walang data na nagagalaw.
*/
const OLD = 'tenant_1_name_1'

export async function upgradeIndexes () {
  for (const Model of [Branch, Category, AddOn, InventoryItem]) {
    try {
      await Model.createIndexes()
      const names = (await Model.collection.indexes()).map(i => i.name)
      if (names.includes(OLD)) await Model.collection.dropIndex(OLD)
    } catch (err) {
      console.error(`Hindi na-update ang index ng ${Model.modelName}:`, err.message)
    }
  }
}
