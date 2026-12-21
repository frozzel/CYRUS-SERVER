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
const { getPos } = require('../services/pos');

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
    let pos; // what the POS did with this order (only on the confirming turn)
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
      pos = await sendToPos(order, out.state, pickupTime);
    }
    // Tell the page the cart changed so it can ask Square for a live price
    // (POST /api/demo/price) after showing the reply. Keeps Square off the reply's critical path.
    const priceCheck = livePricingOn() && out.state.status !== 'confirmed' && cartChanged(state.cart, out.state.cart) && out.state.cart.lines.length > 0;
    await conv.save();

    const speech = await speak(out.reply, req.body.voice);
    return res.json({ ...speech, reply: out.reply, ...orderView(out.state, { pickupTime, pos, priceCheck: priceCheck || undefined }) });
  } catch (err) {
    console.error('Demo talk failed:', err);
    return res.status(500).json({ error: 'Demo ordering failed', details: err.message });
  }
};

// Send a just-confirmed order to the POS (Square), if POS_PROVIDER is set.
// Never breaks the conversation: on failure the order stays saved here and we
// return the error for the ticket. Square call details go back to the browser
// only when DEMO_SHOW_POS_CALLS=true, and never include tokens or guest contact info.
async function sendToPos(order, state, pickupTime) {
  const pos = getPos();
  if (!pos) return undefined;
  try {
    const result = await pos.sendOrder({
      restaurantId: profile.restaurantId,
      cart: state.cart,
      customer: state.customer,
      pickupTime,
      referenceId: String(order._id),
      taxRate: profile.taxRate
    });
    order.status = 'sent_to_pos';
    order.posOrderId = result.posOrderId;
    order.pos = {
      provider: result.provider, environment: result.environment, total: result.total,
      totalsMatch: result.totalsMatch, paid: result.paid, paymentId: result.paymentId || undefined, sentAt: new Date()
    };
    await order.save();
    return {
      provider: result.provider,
      environment: result.environment,
      orderId: result.posOrderId,
      paid: result.paid,
      totalsMatch: result.totalsMatch,
      calls: process.env.DEMO_SHOW_POS_CALLS === 'true' ? result.calls : undefined
    };
  } catch (err) {
    console.error('POS send failed:', err.message);
    order.pos = { provider: pos.name, error: err.message.slice(0, 300), sentAt: new Date() };
    await order.save().catch(() => {});
    return { provider: pos.name, error: 'Could not send the order to the POS. It is saved and the kitchen can still see it.' };
  }
}

function cartChanged(before, after) {
  return JSON.stringify(before?.lines || []) !== JSON.stringify(after?.lines || []);
}

function livePricingOn() {
  return process.env.DEMO_SQUARE_LIVE_PRICING === 'true' && !!getPos();
}

// Live check: Square prices the cart (nothing is created) so the ticket can show
// that Square agrees with every change. Off unless DEMO_SQUARE_LIVE_PRICING=true.
async function quoteFromPos(cart) {
  if (process.env.DEMO_SQUARE_LIVE_PRICING !== 'true') return undefined;
  const pos = getPos();
  if (!pos || !pos.priceCart || !cart?.lines?.length) return undefined;
  try {
    const q = await pos.priceCart({ restaurantId: profile.restaurantId, cart, taxRate: profile.taxRate });
    return {
      provider: q.provider,
      environment: q.environment,
      subtotal: q.subtotal,
      tax: q.tax,
      total: q.total,
      totalsMatch: q.totalsMatch,
      calls: process.env.DEMO_SHOW_POS_CALLS === 'true' ? q.calls : undefined
    };
  } catch (err) {
    console.error('POS price check failed:', err.message);
    return { provider: pos.name, error: 'price check failed' };
  }
}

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
    // After a reload, bring back the "Sent to Square" badge for a confirmed order.
    let pos;
    if (conv?.orderId) {
      const o = await Order.findById(conv.orderId).select('posOrderId pos pickupTime').lean();
      if (o?.posOrderId) pos = { provider: o.pos?.provider, environment: o.pos?.environment, orderId: o.posOrderId, paid: !!o.pos?.paid, totalsMatch: o.pos?.totalsMatch };
      else if (o?.pos?.error) pos = { provider: o.pos.provider, error: 'send failed' };
      return res.json(orderView(state, { pickupTime: o?.pickupTime, pos }));
    }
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
      posOrderId: o.posOrderId,
      pos: o.pos ? { provider: o.pos.provider, paid: o.pos.paid, error: o.pos.error ? 'send failed' : undefined } : undefined,
      lines: summarize(o.cart || { lines: [] }, profile.taxRate).lines
    })));
  } catch (err) {
    res.status(500).json({ error: 'Orders unavailable', details: err.message });
  }
};

// POST /api/demo/price  { conversationsId }  Live Square price for the current cart.
// Called by the page after a reply that changed the cart. Nothing is created in Square.
exports.price = async (req, res) => {
  const { conversationsId } = req.body || {};
  if (!conversationsId || typeof conversationsId !== 'string' || conversationsId.length > 100) {
    return res.status(400).json({ error: 'conversationsId is required' });
  }
  if (!livePricingOn()) return res.json({});
  try {
    const conv = await DemoConversation.findOne({ conversationsId }).select('order').lean();
    const cart = conv?.order?.cart;
    if (!cart?.lines?.length || conv.order.status === 'confirmed') return res.json({});
    const started = Date.now();
    const posQuote = await quoteFromPos(cart);
    if (process.env.DEMO_TIMING_LOG === 'true') console.log(`Demo price check: ${Date.now() - started}ms`);
    return res.json({ posQuote, cartTotal: summarize(cart, profile.taxRate).total });
  } catch (err) {
    console.error('Demo price route failed:', err.message);
    return res.json({ posQuote: { error: 'price check failed' } });
  }
};
