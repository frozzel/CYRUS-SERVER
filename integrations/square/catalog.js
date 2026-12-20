// Menu -> Square catalog. Works on our menu format (data/harbor-menu.json /
// models/menuItem.js): items with integer-cent prices and modifier groups.
//
// Square's batch upsert replaces whole objects, so a re-sync must reuse the
// real Square IDs (and versions) from the last sync. Otherwise every sync would
// create duplicate items. idMap holds { ourKey: squareId } between syncs.

const { idempotencyKey } = require('./client');

// Our stable keys. As "#key" they are Square temporary IDs for first creation.
const KEYS = {
  tax: () => '#tax__sales',
  category: (name) => `#cat__${slug(name)}`,
  item: (itemId) => `#item__${itemId}`,
  variation: (itemId) => `#var__${itemId}`,
  modList: (itemId, groupId) => `#mods__${itemId}__${groupId}`,
  modifier: (itemId, groupId, optionId) => `#mod__${itemId}__${groupId}__${optionId}`
};

function slug(s) {
  return String(s || 'uncategorized').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Build the Square catalog objects for a menu.
// opts.idMap:   { key: squareId } from earlier syncs (reused instead of # temp IDs)
// opts.versions:{ squareId: version } current Square versions for those IDs
function buildCatalogObjects(menu, { taxRate = 0.07, taxName = 'Sales tax', currency = 'USD', idMap = {}, versions = {} } = {}) {
  const ref = (key) => idMap[key] || key;
  const withVersion = (obj) => {
    const v = versions[obj.id];
    return v !== undefined ? { ...obj, version: v } : obj;
  };
  const money = (amount) => ({ amount, currency });

  const objects = [];
  const taxKey = KEYS.tax();
  objects.push(withVersion({
    type: 'TAX',
    id: ref(taxKey),
    tax_data: {
      name: taxName,
      calculation_phase: 'TAX_SUBTOTAL_PHASE',
      inclusion_type: 'ADDITIVE',
      percentage: String(Math.round(taxRate * 100000) / 1000), // 0.07 -> "7"
      applies_to_custom_amounts: false,
      enabled: true
    }
  }));

  const categories = [...new Set(menu.map(i => i.category || 'Uncategorized'))];
  for (const name of categories) {
    objects.push(withVersion({ type: 'CATEGORY', id: ref(KEYS.category(name)), category_data: { name } }));
  }

  menu.forEach((item, itemIndex) => {
    const groups = item.modifierGroups || [];
    const modifierListInfo = [];

    groups.forEach((g, gi) => {
      const listId = ref(KEYS.modList(item.itemId, g.groupId));
      const single = g.max === 1;
      objects.push(withVersion({
        type: 'MODIFIER_LIST',
        id: listId,
        modifier_list_data: {
          name: `${item.name}: ${g.name}`,
          selection_type: single ? 'SINGLE' : 'MULTIPLE',
          modifiers: g.options.map((o, oi) => withVersion({
            type: 'MODIFIER',
            id: ref(KEYS.modifier(item.itemId, g.groupId, o.optionId)),
            modifier_data: {
              name: o.name,
              price_money: money(o.priceDelta || 0),
              modifier_list_id: listId,
              ordinal: oi + 1
            }
          }))
        }
      }));
      modifierListInfo.push({
        modifier_list_id: listId,
        min_selected_modifiers: g.required ? 1 : 0,
        max_selected_modifiers: g.max || 0, // 0 = no maximum
        enabled: true
      });
    });

    const itemId = ref(KEYS.item(item.itemId));
    const categoryId = ref(KEYS.category(item.category || 'Uncategorized'));
    objects.push(withVersion({
      type: 'ITEM',
      id: itemId,
      item_data: {
        name: item.name,
        description_html: item.description ? `<p>${escapeHtml(item.description)}</p>` : undefined,
        categories: [{ id: categoryId, ordinal: itemIndex + 1 }],
        reporting_category: { id: categoryId },
        tax_ids: [ref(taxKey)],
        modifier_list_info: modifierListInfo,
        variations: [withVersion({
          type: 'ITEM_VARIATION',
          id: ref(KEYS.variation(item.itemId)),
          item_variation_data: {
            item_id: itemId,
            name: 'Regular',
            pricing_type: 'FIXED_PRICING',
            price_money: money(item.price),
            sellable: item.available !== false
          }
        })]
      }
    }));
  });

  return objects;
}

// Collect { id: version } for objects and their nested variations/modifiers.
function collectVersions(objects = []) {
  const versions = {};
  const walk = (o) => {
    if (!o || !o.id) return;
    if (o.version !== undefined) versions[o.id] = o.version;
    (o.item_data?.variations || []).forEach(walk);
    (o.modifier_list_data?.modifiers || []).forEach(walk);
  };
  objects.forEach(walk);
  return versions;
}

// Push the menu into Square. store = { load(), save(idMap) } (see catalogStore.js).
async function syncMenu(client, menu, store, opts = {}) {
  let idMap = (await store.load()) || {};

  // Get current versions for everything we created before. Anything deleted in
  // the Square dashboard since is dropped from the map and created again.
  let versions = {};
  const knownIds = [...new Set(Object.values(idMap))];
  if (knownIds.length) {
    const found = [];
    for (let i = 0; i < knownIds.length; i += 1000) {
      const res = await client.post('/v2/catalog/batch-retrieve', { object_ids: knownIds.slice(i, i + 1000) });
      found.push(...(res.objects || []));
    }
    versions = collectVersions(found);
    idMap = Object.fromEntries(Object.entries(idMap).filter(([, id]) => versions[id] !== undefined));
  }

  const objects = buildCatalogObjects(menu, { ...opts, idMap, versions });
  const res = await client.post('/v2/catalog/batch-upsert', {
    idempotency_key: idempotencyKey(),
    batches: [{ objects }]
  });

  const created = res.id_mappings || [];
  for (const m of created) idMap[m.client_object_id] = m.object_id;
  await store.save(idMap);

  return {
    objectsSent: countObjects(objects),
    created: created.length,
    updated: countObjects(objects) - created.length,
    idMap
  };
}

function countObjects(objects) {
  let n = 0;
  const walk = (o) => {
    n++;
    (o.item_data?.variations || []).forEach(walk);
    (o.modifier_list_data?.modifiers || []).forEach(walk);
  };
  objects.forEach(walk);
  return n;
}

// Read the catalog back from Square in a readable shape.
async function listCatalog(client) {
  const all = [];
  let cursor;
  do {
    const res = await client.get('/v2/catalog/list', { types: 'ITEM,MODIFIER_LIST,CATEGORY,TAX', cursor });
    all.push(...(res.objects || []));
    cursor = res.cursor;
  } while (cursor);

  const byId = Object.fromEntries(all.map(o => [o.id, o]));
  const items = all.filter(o => o.type === 'ITEM' && !o.is_deleted).map(o => ({
    id: o.id,
    name: o.item_data.name,
    categories: (o.item_data.categories || []).map(c => byId[c.id]?.category_data?.name || c.id),
    taxes: (o.item_data.tax_ids || []).map(id => byId[id]?.tax_data?.name || id),
    variations: (o.item_data.variations || []).map(v => ({
      id: v.id,
      name: v.item_variation_data.name,
      price: v.item_variation_data.price_money?.amount ?? null
    })),
    modifierLists: (o.item_data.modifier_list_info || []).map(info => {
      const list = byId[info.modifier_list_id];
      return {
        id: info.modifier_list_id,
        name: list?.modifier_list_data?.name,
        min: info.min_selected_modifiers,
        max: info.max_selected_modifiers,
        modifiers: (list?.modifier_list_data?.modifiers || []).map(m => ({
          id: m.id,
          name: m.modifier_data.name,
          price: m.modifier_data.price_money?.amount ?? 0
        }))
      };
    })
  }));
  const taxes = all.filter(o => o.type === 'TAX').map(o => ({ id: o.id, name: o.tax_data.name, percentage: o.tax_data.percentage }));
  return { items, taxes, objectCount: all.length };
}

// Compare our menu with what Square has. Returns a list of problems (empty = match).
function verifyCatalog(menu, catalog, idMap) {
  const problems = [];
  const byId = Object.fromEntries(catalog.items.map(i => [i.id, i]));
  for (const item of menu) {
    const sq = byId[idMap[KEYS.item(item.itemId)]];
    if (!sq) { problems.push(`${item.name}: not in Square`); continue; }
    if (sq.name !== item.name) problems.push(`${item.name}: name in Square is "${sq.name}"`);
    const price = sq.variations[0]?.price;
    if (price !== item.price) problems.push(`${item.name}: price ${price} in Square, ${item.price} on menu`);
    for (const g of item.modifierGroups || []) {
      const list = sq.modifierLists.find(l => l.id === idMap[KEYS.modList(item.itemId, g.groupId)]);
      if (!list) { problems.push(`${item.name}: ${g.name} options missing`); continue; }
      if ((g.required ? 1 : 0) !== list.min) problems.push(`${item.name}: ${g.name} required=${!!g.required} but min is ${list.min}`);
      for (const o of g.options) {
        const m = list.modifiers.find(x => x.id === idMap[KEYS.modifier(item.itemId, g.groupId, o.optionId)]);
        if (!m) problems.push(`${item.name}: ${o.name} missing`);
        else if (m.price !== (o.priceDelta || 0)) problems.push(`${item.name}: ${o.name} price ${m.price} in Square, ${o.priceDelta || 0} on menu`);
      }
    }
  }
  return problems;
}

module.exports = { KEYS, buildCatalogObjects, collectVersions, syncMenu, listCatalog, verifyCatalog, countObjects };
