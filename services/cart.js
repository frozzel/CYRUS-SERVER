// Pure cart logic for Arwin takeout ordering.
// Money is always integer cents. Nothing here touches the database or OpenAI,
// so every rule can be unit tested.

const TAX_RATE = Number(process.env.ORDER_TAX_RATE || 0.07);
const MAX_QTY = 20;

function emptyCart() {
  return { lines: [], nextLineId: 1 };
}

function findItem(menu, itemId) {
  const item = menu.find(m => m.itemId === itemId);
  if (!item) throw new CartError(`Unknown item "${itemId}". Only items on the menu can be ordered.`);
  if (item.available === false) throw new CartError(`${item.name} is not available right now.`);
  return item;
}

// selections: [{ groupId, optionIds: [..] }]
function resolveModifiers(item, selections = []) {
  const groups = item.modifierGroups || [];
  const chosen = [];
  for (const sel of selections) {
    const group = groups.find(g => g.groupId === sel.groupId);
    if (!group) throw new CartError(`"${sel.groupId}" is not an option for ${item.name}.`);
    const ids = [...new Set(sel.optionIds || [])];
    if (group.max && ids.length > group.max) {
      throw new CartError(`${group.name}: choose at most ${group.max}.`);
    }
    for (const id of ids) {
      const opt = group.options.find(o => o.optionId === id);
      if (!opt) throw new CartError(`"${id}" is not a choice for ${group.name} on ${item.name}.`);
      chosen.push({ groupId: group.groupId, optionId: opt.optionId, name: opt.name, priceDelta: opt.priceDelta || 0 });
    }
  }
  const missing = groups.filter(g => g.required && !chosen.some(c => c.groupId === g.groupId));
  if (missing.length) {
    throw new CartError(`Still need: ${missing.map(g => `${g.name} (${g.options.map(o => o.name).join(', ')})`).join('; ')}.`);
  }
  return chosen;
}

function checkQty(qty) {
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
    throw new CartError(`Quantity must be a whole number from 1 to ${MAX_QTY}.`);
  }
}

function linePrice(line) {
  const each = line.unitPrice + line.modifiers.reduce((s, m) => s + m.priceDelta, 0);
  return each * line.qty;
}

function addItem(cart, menu, { itemId, qty = 1, modifiers = [], notes = '' }) {
  checkQty(qty);
  const item = findItem(menu, itemId);
  const line = {
    lineId: cart.nextLineId,
    itemId: item.itemId,
    name: item.name,
    qty,
    unitPrice: item.price,
    modifiers: resolveModifiers(item, modifiers),
    notes: String(notes || '').slice(0, 140)
  };
  return { cart: { lines: [...cart.lines, line], nextLineId: cart.nextLineId + 1 }, line };
}

function updateItem(cart, menu, { lineId, qty, modifiers, notes }) {
  const existing = cart.lines.find(l => l.lineId === lineId);
  if (!existing) throw new CartError(`There is no line ${lineId} in the order.`);
  const item = findItem(menu, existing.itemId);
  const line = { ...existing };
  if (qty !== undefined) { checkQty(qty); line.qty = qty; }
  if (modifiers !== undefined) line.modifiers = resolveModifiers(item, modifiers);
  if (notes !== undefined) line.notes = String(notes || '').slice(0, 140);
  return { cart: { ...cart, lines: cart.lines.map(l => (l.lineId === lineId ? line : l)) }, line };
}

function removeItem(cart, { lineId }) {
  if (!cart.lines.some(l => l.lineId === lineId)) throw new CartError(`There is no line ${lineId} in the order.`);
  return { cart: { ...cart, lines: cart.lines.filter(l => l.lineId !== lineId) } };
}

function totals(cart, taxRate = TAX_RATE) {
  const subtotal = cart.lines.reduce((s, l) => s + linePrice(l), 0);
  const tax = Math.round(subtotal * taxRate);
  return { subtotal, tax, total: subtotal + tax };
}

function summarize(cart, taxRate = TAX_RATE) {
  return {
    lines: cart.lines.map(l => ({
      lineId: l.lineId,
      qty: l.qty,
      name: l.name,
      modifiers: l.modifiers.map(m => m.name),
      notes: l.notes || undefined,
      lineTotal: linePrice(l)
    })),
    ...totals(cart, taxRate)
  };
}

class CartError extends Error {}

module.exports = { emptyCart, addItem, updateItem, removeItem, totals, summarize, linePrice, CartError, TAX_RATE };
