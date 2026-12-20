// Records each Square API call (method, path, status, time, short summary) for
// the demo's "Square calls" console and GET /api/square/trace.
// Never stores tokens, request bodies, or guest phone/email: summaries are built
// only from safe response fields.

const money = (m) => (m && m.amount !== undefined ? `$${(Number(m.amount) / 100).toFixed(2)}` : '');

function summarizeCall(method, path, data) {
  if (!data) return '';
  if (data.errors && data.errors.length) return data.errors.map(e => e.code).join(', ');
  if (path.startsWith('/v2/locations')) {
    if (data.locations) return `${data.locations.length} location(s)`;
    if (data.location) return `location "${data.location.name}"`;
  }
  if (path === '/v2/catalog/batch-upsert') return `${(data.objects || []).length} objects saved, ${(data.id_mappings || []).length} new`;
  if (path === '/v2/catalog/batch-retrieve' || path === '/v2/catalog/list') return `${(data.objects || []).length} catalog objects`;
  if (data.order) {
    const o = data.order;
    const fState = o.fulfillments?.[0]?.state;
    return `${(o.line_items || []).length} lines, total ${money(o.total_money)}, tax ${money(o.total_tax_money)}` +
      (o.state ? `, ${o.state}` : '') + (fState ? `, pickup ${fState}` : '');
  }
  if (data.payment) {
    const p = data.payment;
    const card = p.card_details?.card;
    return `payment ${p.status} ${money(p.amount_money)}` + (card ? ` ${card.card_brand} ****${card.last_4}` : '');
  }
  return '';
}

function createTraceBuffer(max = 50) {
  let items = [];
  let seq = 0;
  return {
    push(entry) {
      items.push({ seq: ++seq, at: new Date().toISOString(), ...entry });
      if (items.length > max) items = items.slice(-max);
    },
    list(sinceSeq = 0) { return items.filter(i => i.seq > sinceSeq); },
    clear() { items = []; }
  };
}

// One shared buffer for the server process.
const traceBuffer = createTraceBuffer(100);

module.exports = { summarizeCall, createTraceBuffer, traceBuffer };
