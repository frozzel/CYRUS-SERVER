// Where calls and orders are kept: MongoDB on the server, plain memory in tests.
function mongoStore() {
  const { PhoneCall, PhoneOrder } = require('./models');
  return {
    getCall: callSid => PhoneCall.findOne({ callSid }).lean(),
    saveCall: ({ callSid, callerId, history, state, turns }) =>
      PhoneCall.updateOne({ callSid }, { $set: { callerId, history, state, turns } }, { upsert: true }),
    saveOrder: order => PhoneOrder.updateOne({ callSid: order.callSid }, { $setOnInsert: order }, { upsert: true })
  };
}

function memoryStore() {
  const calls = new Map(), orders = new Map();
  return {
    calls, orders,
    getCall: async id => structuredClone(calls.get(id)) || null,
    saveCall: async call => { calls.set(call.callSid, structuredClone(call)); },
    saveOrder: async order => { if (!orders.has(order.callSid)) orders.set(order.callSid, structuredClone(order)); }
  };
}

module.exports = { mongoStore, memoryStore };
