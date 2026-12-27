// Phone calls and phone orders. Kept apart from the web demo's collections because its
// kitchen view is public and callers may give real names. Both delete themselves after 7 days.
const mongoose = require('mongoose');
const { Schema } = mongoose;
const inAWeek = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

const PhoneCallSchema = new Schema({
  callSid: { type: String, required: true, unique: true }, // Twilio's call ID, or "test-..." when simulated
  callerId: String,
  history: { type: [Schema.Types.Mixed], default: [] }, // OpenAI messages, including tool calls
  voice: String,
  minutes: Number, // billed minutes, filled in when the call ends
  state: Schema.Types.Mixed, // cart, customer, status, message
  turns: { type: [Schema.Types.Mixed], default: [] }, // { ms, tools, usage }
  expiresAt: { type: Date, default: inAWeek }
}, { timestamps: true, collection: 'phone_calls' });
PhoneCallSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const PhoneOrderSchema = new Schema({
  callSid: { type: String, required: true, unique: true }, // one order per call, so a repeat can't duplicate it
  restaurantId: String,
  cart: Schema.Types.Mixed,
  customer: { name: String, phone: String },
  totals: { subtotal: Number, tax: Number, total: Number }, // cents
  pickupTime: Date,
  status: { type: String, default: 'placed' }, // placed | sending | sent_to_pos | failed
  pos: Schema.Types.Mixed, // { provider, orderId, paid, total, totalsMatch } or { error }
  expiresAt: { type: Date, default: inAWeek }
}, { timestamps: true, collection: 'phone_orders' });
PhoneOrderSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Phone minutes used each month, for the spending cap. Kept, unlike the calls themselves.
const PhoneUsageSchema = new Schema({
  month: { type: String, required: true, unique: true }, // '2027-01', Atlanta time
  minutes: { type: Number, default: 0 },
  calls: { type: Number, default: 0 }
}, { collection: 'phone_usage' });

module.exports = {
  PhoneUsage: mongoose.models.PhoneUsage || mongoose.model('PhoneUsage', PhoneUsageSchema),
  PhoneCall: mongoose.models.PhoneCall || mongoose.model('PhoneCall', PhoneCallSchema),
  PhoneOrder: mongoose.models.PhoneOrder || mongoose.model('PhoneOrder', PhoneOrderSchema)
};
