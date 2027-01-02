// Call records: who called, whether you took it, and the minutes used. What was said is saved with
// the website chats (models/conversations.js), so leads and HubSpot work the same way.
const mongoose = require('mongoose');
const { Schema } = mongoose;
const DAY = 24 * 60 * 60 * 1000;

const CompanyCallSchema = new Schema({
  callSid: { type: String, required: true, unique: true },
  callerId: String, // 10 digits, or missing when hidden
  month: { type: String, index: true }, // '2027-01', Eastern
  takenByYou: Boolean,
  minutes: Number, // with Arwin
  outcome: { type: String, enum: ['lead', 'nothing said', 'spam'] },
  expiresAt: { type: Date, default: () => new Date(Date.now() + 60 * DAY) }
}, { timestamps: true, collection: 'company_calls' });
CompanyCallSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
const CompanyCall = mongoose.models.CompanyCall || mongoose.model('CompanyCall', CompanyCallSchema);

function mongoStore() {
  return {
    start: (callSid, fields) => CompanyCall.updateOne({ callSid }, { $setOnInsert: fields }, { upsert: true, setDefaultsOnInsert: true }),
    update: (callSid, set) => CompanyCall.updateOne({ callSid }, { $set: set }),
    get: (callSid) => CompanyCall.findOne({ callSid }).lean(),
    callsToday: (callerId, now = new Date()) => CompanyCall.countDocuments({ callerId, createdAt: { $gte: new Date(+now - DAY) } }),
    monthMinutes: async (month) => (await CompanyCall.aggregate([{ $match: { month } }, { $group: { _id: null, n: { $sum: '$minutes' } } }]))[0]?.n || 0
  };
}

function memoryStore() {
  const calls = new Map();
  return {
    calls,
    start: async (callSid, fields) => { if (!calls.has(callSid)) calls.set(callSid, { callSid, createdAt: new Date(), ...fields }); },
    update: async (callSid, set) => { calls.set(callSid, { ...calls.get(callSid), ...set }); },
    get: async (callSid) => calls.get(callSid) || null,
    callsToday: async (callerId, now = new Date()) => [...calls.values()].filter((c) => c.callerId === callerId && c.createdAt >= new Date(+now - DAY)).length,
    monthMinutes: async (month) => [...calls.values()].filter((c) => c.month === month).reduce((n, c) => n + (c.minutes || 0), 0)
  };
}

module.exports = { mongoStore, memoryStore, CompanyCall };
