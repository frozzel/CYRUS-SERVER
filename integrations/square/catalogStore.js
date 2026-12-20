// Where we keep { ourKey: squareId } between catalog syncs.
// Mongo store for the server; memory store for tests and scripts.
const mongoose = require('mongoose');

const SquareCatalogMapSchema = new mongoose.Schema({
  restaurantId: { type: String, required: true },
  environment: { type: String, required: true }, // sandbox | production
  idMap: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true, minimize: false });
SquareCatalogMapSchema.index({ restaurantId: 1, environment: 1 }, { unique: true });

const SquareCatalogMap = mongoose.models.SquareCatalogMap ||
  mongoose.model('SquareCatalogMap', SquareCatalogMapSchema);

function mongoStore(restaurantId, environment, Model = SquareCatalogMap) {
  return {
    async load() {
      const doc = await Model.findOne({ restaurantId, environment }).lean();
      return doc ? doc.idMap : {};
    },
    async save(idMap) {
      await Model.updateOne({ restaurantId, environment }, { $set: { idMap } }, { upsert: true });
    }
  };
}

function memoryStore(initial = {}) {
  let idMap = { ...initial };
  return {
    async load() { return { ...idMap }; },
    async save(m) { idMap = { ...m }; },
    peek: () => idMap
  };
}

module.exports = { mongoStore, memoryStore, SquareCatalogMap };
