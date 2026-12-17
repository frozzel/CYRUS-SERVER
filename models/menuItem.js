const mongoose = require('mongoose');
const { Schema } = mongoose;

const optionSchema = new Schema({
  optionId: { type: String, required: true },
  name: { type: String, required: true },
  priceDelta: { type: Number, default: 0 } // cents
}, { _id: false });

const groupSchema = new Schema({
  groupId: { type: String, required: true },
  name: { type: String, required: true },
  required: { type: Boolean, default: false },
  max: { type: Number },
  options: { type: [optionSchema], default: [] }
}, { _id: false });

const MenuItemSchema = new Schema({
  restaurantId: { type: String, required: true, index: true },
  itemId: { type: String, required: true },
  name: { type: String, required: true },
  category: { type: String },
  description: { type: String },
  price: { type: Number, required: true }, // cents
  allergens: { type: [String], default: [] },
  modifierGroups: { type: [groupSchema], default: [] },
  available: { type: Boolean, default: true }
}, { timestamps: true });

MenuItemSchema.index({ restaurantId: 1, itemId: 1 }, { unique: true });

module.exports = mongoose.models.MenuItem || mongoose.model('MenuItem', MenuItemSchema);
