// Conversations for the restaurant ordering demo (/api/demo).
// Kept in their own collection so demo chats never mix with Cyrus Group leads.
const mongoose = require('mongoose');
const { Schema } = mongoose;

const messageSchema = new Schema({
  role: { type: String, enum: ['user', 'assistant'], required: true },
  text: { type: String, required: true },
  timestamp: { type: Date, default: Date.now }
}, { _id: false });

const DemoConversationSchema = new Schema({
  conversationsId: { type: String, required: true, unique: true, index: true },
  messages: { type: [messageSchema], default: [] },
  order: { type: Schema.Types.Mixed }, // cart, customer and status from services/orderTools
  orderId: { type: Schema.Types.ObjectId, ref: 'Order' },
  // Demo chats clean themselves up after 7 days.
  expiresAt: { type: Date, default: () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) }
}, { timestamps: true, collection: 'demo_conversations' });

DemoConversationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.DemoConversation || mongoose.model('DemoConversation', DemoConversationSchema);
