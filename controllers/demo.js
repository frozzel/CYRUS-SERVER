// Restaurant ordering demo (/api/demo): Arwin as the takeout host for Harbor Street Tavern.
// Separate from /api/avatar: its own conversations collection, no HubSpot leads, no lead emails.
const textToSpeech = require('../Utils/tts');
const DemoConversation = require('../models/demoConversation');
const Order = require('../models/order');
const profile = require('../config/demoAgent');
const { loadMenu } = require('../services/menu');
const { runOrderTurn } = require('../services/orderAgent');
const { newOrderState } = require('../services/orderTools');
const { summarize } = require('../services/cart');

const MAX_TEXT = 1000;
const HISTORY = 30;

async function findOrCreate(conversationsId) {
  return (await DemoConversation.findOne({ conversationsId })) || new DemoConversation({ conversationsId });
}

function orderView(state, extra = {}) {
  return {
    order: summarize(state.cart, profile.taxRate),
    status: state.status,
    customer: state.customer,
    ...extra
  };
}

async function speak(text, voice) {
  try {
    return await textToSpeech(text, voice);
  } catch (err) {
    console.error('Demo TTS failed:', err.message);
    return { error: 'TTS conversion failed' };
  }
}

// POST /api/demo/talk  { text, conversationsId, voice? }
exports.talk = async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, MAX_TEXT);
  const { conversationsId } = req.body || {};
  if (!text) return res.status(400).json({ error: 'text is required' });
  if (!conversationsId) return res.status(400).json({ error: 'conversationsId is required' });

  try {
    const conv = await findOrCreate(conversationsId);
    const menu = await loadMenu(profile.restaurantId);
    const state = conv.order?.cart ? conv.order : newOrderState();
    const wasConfirmed = state.status === 'confirmed';

    const messages = [
      { role: 'system', content: profile.systemPrompt },
      ...conv.messages.slice(-HISTORY).map(m => ({ role: m.role, content: m.text })),
      { role: 'user', content: text }
    ];

    const out = await runOrderTurn({ messages, state, menu, taxRate: profile.taxRate });

    conv.messages.push({ role: 'user', text }, { role: 'assistant', text: out.reply || '...' });
    conv.order = out.state;
    conv.markModified('order');

    let pickupTime;
    if (!wasConfirmed && out.state.status === 'confirmed') {
      const t = summarize(out.state.cart, profile.taxRate);
      pickupTime = new Date(Date.now() + profile.prepMinutes * 60 * 1000);
      const order = await Order.create({
        restaurantId: profile.restaurantId,
        conversationsId,
        status: 'confirmed',
        cart: out.state.cart,
        customer: out.state.customer,
        totals: { subtotal: t.subtotal, tax: t.tax, total: t.total },
        pickupTime,
        confirmedAt: new Date()
      });
      conv.orderId = order._id;
    }
    await conv.save();

    const speech = await speak(out.reply, req.body.voice);
    return res.json({ ...speech, reply: out.reply, ...orderView(out.state, { pickupTime }) });
  } catch (err) {
    console.error('Demo talk failed:', err);
    return res.status(500).json({ error: 'Demo ordering failed', details: err.message });
  }
};

// POST /api/demo/talk2  { text, conversationsId, voice? }  Spoken greeting, saved to the demo chat only.
exports.greet = async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, MAX_TEXT);
  const { conversationsId } = req.body || {};
  if (!text) return res.status(400).json({ error: 'text is required' });

  try {
    if (conversationsId) {
      const conv = await findOrCreate(conversationsId);
      conv.messages.push({ role: 'assistant', text });
      await conv.save();
    }
  } catch (err) {
    console.error('Demo greeting save failed:', err.message);
  }
  return res.json(await speak(text, req.body.voice));
};

// GET /api/demo/menu  Menu for the order panel.
exports.menu = async (req, res) => {
  try {
    const menu = await loadMenu(profile.restaurantId);
    res.json({ restaurantId: profile.restaurantId, items: menu.filter(m => m.available !== false) });
  } catch (err) {
    res.status(500).json({ error: 'Menu unavailable', details: err.message });
  }
};

// GET /api/demo/order/:conversationsId  Current ticket for one chat.
exports.currentOrder = async (req, res) => {
  try {
    const conv = await DemoConversation.findOne({ conversationsId: req.params.conversationsId }).lean();
    const state = conv?.order?.cart ? conv.order : newOrderState();
    res.json(orderView(state));
  } catch (err) {
    res.status(500).json({ error: 'Order lookup failed', details: err.message });
  }
};

// GET /api/demo/orders  Recent confirmed orders for the kitchen view.
exports.kitchenOrders = async (req, res) => {
  try {
    const orders = await Order.find({ restaurantId: profile.restaurantId })
      .sort({ createdAt: -1 }).limit(25).lean();
    res.json(orders.map(o => ({
      id: o._id,
      status: o.status,
      customer: { name: o.customer?.name },
      pickupTime: o.pickupTime,
      confirmedAt: o.confirmedAt,
      totals: o.totals,
      lines: summarize(o.cart || { lines: [] }, profile.taxRate).lines
    })));
  } catch (err) {
    res.status(500).json({ error: 'Orders unavailable', details: err.message });
  }
};
