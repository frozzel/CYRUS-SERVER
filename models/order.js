const mongoose = require('mongoose');
const { Schema } = mongoose;

const OrderSchema = new Schema({
  restaurantId: { type: String, required: true, index: true },
  conversationsId: { type: String, required: true, index: true },
  status: { type: String, enum: ['open', 'confirmed', 'sent_to_pos', 'ready', 'picked_up', 'cancelled'], default: 'open' },
  cart: { type: Schema.Types.Mixed, default: () => ({ lines: [], nextLineId: 1 }) },
  customer: { name: String, phone: String, email: String },
  totals: { subtotal: Number, tax: Number, total: Number }, // cents
  pickupTime: Date,
  posOrderId: String, // e.g. Square sandbox order id
  confirmedAt: Date
}, { timestamps: true });

module.exports = mongoose.models.Order || mongoose.model('Order', OrderSchema);
