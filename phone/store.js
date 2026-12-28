// Where calls, orders and minutes are kept: MongoDB on the server, plain memory in tests.
const dayAgo = now => new Date(now.getTime() - 24 * 60 * 60 * 1000);

function mongoStore() {
  const { PhoneCall, PhoneOrder, PhoneUsage } = require('./models');
  return {
    getCall: callSid => PhoneCall.findOne({ callSid, state: { $exists: true } }).lean(), // not one that has only been answered
    saveCall: ({ callSid, callerId, history, state, turns }) =>
      PhoneCall.updateOne({ callSid }, { $set: { callerId, history, state, turns } }, { upsert: true }),
    // A new order, or the same call trying again: always one record per call.
    saveOrder: ({ callSid, ...order }) => PhoneOrder.updateOne({ callSid }, { $set: order }, { upsert: true }),
    getOrder: callSid => PhoneOrder.findOne({ callSid }).lean(),
    updateOrder: (callSid, set) => PhoneOrder.updateOne({ callSid }, { $set: set }),
    recentOrders: () => PhoneOrder.find().sort({ createdAt: -1 }).limit(25).lean(),
    // For the calls page: the newest calls, each with its order if it has one.
    async recentCalls() {
      const calls = await PhoneCall.find({ state: { $exists: true } }).sort({ createdAt: -1 }).limit(50).lean();
      const orders = await PhoneOrder.find({ callSid: { $in: calls.map(c => c.callSid) } }).lean();
      const byCall = new Map(orders.map(o => [o.callSid, o]));
      return calls.map(call => ({ call, order: byCall.get(call.callSid) || null }));
    },
    // The call was answered. Kept with the call record, so it counts toward the daily limit.
    noteCall: (callSid, { callerId, voice }) => PhoneCall.updateOne({ callSid }, { $set: { callerId, voice } }, { upsert: true, setDefaultsOnInsert: true }),
    callsToday: (callerId, now) => PhoneCall.countDocuments({ callerId, createdAt: { $gte: dayAgo(now) } }),
    callsEver: callerId => PhoneCall.countDocuments({ callerId }),
    monthMinutes: async month => (await PhoneUsage.findOne({ month }).lean())?.minutes || 0,
    // Counted once per call, even if two things report the call ending.
    async addMinutes(callSid, minutes, month) {
      const r = await PhoneCall.updateOne({ callSid, minutes: null }, { $set: { minutes } });
      if (r.modifiedCount) await PhoneUsage.updateOne({ month }, { $inc: { minutes, calls: 1 } }, { upsert: true });
    }
  };
}

function memoryStore() {
  const calls = new Map(), orders = new Map(), usage = new Map(), answered = [];
  return {
    calls, orders, usage, answered,
    getCall: async id => (calls.get(id)?.history ? structuredClone(calls.get(id)) : null),
    saveCall: async call => { calls.set(call.callSid, { ...calls.get(call.callSid), ...structuredClone(call) }); },
    saveOrder: async order => { orders.set(order.callSid, { ...orders.get(order.callSid), ...structuredClone(order) }); },
    getOrder: async id => structuredClone(orders.get(id)) || null,
    updateOrder: async (id, set) => { orders.set(id, { ...orders.get(id), ...structuredClone(set) }); },
    recentOrders: async () => [...orders.values()].reverse(),
    recentCalls: async () => [...calls.values()].filter(c => c.history).reverse().map(call => structuredClone({ call, order: orders.get(call.callSid) || null })),
    noteCall: async (callSid, { callerId, voice }) => { calls.set(callSid, { ...calls.get(callSid), callSid, callerId, voice }); answered.push({ callerId, at: new Date() }); },
    callsToday: async (callerId, now) => answered.filter(a => a.callerId === callerId && a.at >= dayAgo(now)).length,
    callsEver: async callerId => answered.filter(a => a.callerId === callerId).length,
    monthMinutes: async month => usage.get(month) || 0,
    async addMinutes(callSid, minutes, month) {
      const call = calls.get(callSid);
      if (!call || call.minutes) return;
      call.minutes = minutes;
      usage.set(month, (usage.get(month) || 0) + minutes);
    }
  };
}

module.exports = { mongoStore, memoryStore };
