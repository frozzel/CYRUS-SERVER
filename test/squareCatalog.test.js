const test = require('node:test');
const assert = require('node:assert/strict');
const menu = require('../data/harbor-menu.json');
const { buildCatalogObjects, syncMenu, verifyCatalog, KEYS, countObjects } = require('../integrations/square/catalog');
const { memoryStore } = require('../integrations/square/catalogStore');
const { updateLocation } = require('../integrations/square/locations');

const find = (objects, id) => {
  for (const o of objects) {
    if (o.id === id) return o;
    for (const n of [...(o.item_data?.variations || []), ...(o.modifier_list_data?.modifiers || [])]) {
      if (n.id === id) return n;
    }
  }
};

test('first build uses # temp IDs, cent prices and the 7% tax', () => {
  const objects = buildCatalogObjects(menu, { taxRate: 0.07 });
  const burger = find(objects, KEYS.item('harbor-burger'));
  assert.equal(burger.type, 'ITEM');
  assert.equal(burger.item_data.variations[0].item_variation_data.price_money.amount, 1595);
  assert.equal(burger.item_data.variations[0].item_variation_data.item_id, burger.id);
  assert.deepEqual(burger.item_data.tax_ids, [KEYS.tax()]);
  assert.equal(find(objects, KEYS.tax()).tax_data.percentage, '7');
  assert.ok(objects.every(o => o.id.startsWith('#')));
  assert.equal(burger.item_data.description_html.startsWith('<p>'), true);
});

test('required groups get min 1, max follows the menu, paid add-ons keep their price', () => {
  const objects = buildCatalogObjects(menu);
  const burger = find(objects, KEYS.item('harbor-burger'));
  const temp = burger.item_data.modifier_list_info.find(i => i.modifier_list_id === KEYS.modList('harbor-burger', 'temp'));
  assert.equal(temp.min_selected_modifiers, 1);
  assert.equal(temp.max_selected_modifiers, 1);
  const salad = find(objects, KEYS.item('harbor-salad'));
  const protein = salad.item_data.modifier_list_info[0];
  assert.equal(protein.min_selected_modifiers, 0);
  const salmon = find(objects, KEYS.modifier('harbor-salad', 'protein', 'salmon'))
    || find(objects, KEYS.modList('harbor-salad', 'protein')).modifier_list_data.modifiers.find(m => m.modifier_data.name.toLowerCase().includes('salmon'));
  assert.equal(salmon.modifier_data.price_money.amount, 700);
  assert.equal(find(objects, KEYS.modList('harbor-burger', 'temp')).modifier_list_data.selection_type, 'SINGLE');
});

test('items without modifier groups have an empty modifier_list_info', () => {
  const pie = find(buildCatalogObjects(menu), KEYS.item('key-lime-pie'));
  assert.deepEqual(pie.item_data.modifier_list_info, []);
});

// A tiny fake Square: hands out IDs, tracks versions, refuses stale versions.
function fakeSquare() {
  let n = 0;
  const db = new Map(); // id -> object (with nested)
  const calls = [];
  const assign = (o, mappings) => {
    if (o.id.startsWith('#')) {
      const real = `SQ${++n}`;
      mappings.push({ client_object_id: o.id, object_id: real });
      o.id = real;
    }
    return o;
  };
  return {
    calls,
    db,
    client: {
      async post(path, body) {
        calls.push(path);
        if (path === '/v2/catalog/batch-retrieve') {
          return { objects: body.object_ids.map(id => db.get(id)).filter(Boolean) };
        }
        if (path === '/v2/catalog/batch-upsert') {
          const objects = JSON.parse(JSON.stringify(body.batches[0].objects));
          for (const o of objects) {
            const prev = db.get(o.id);
            if (prev && o.version !== prev.version) throw new Error('VERSION_MISMATCH');
          }
          const mappings = [];
          const swap = {};
          const walk = (o) => { const old = o.id; assign(o, mappings); swap[old] = o.id; (o.item_data?.variations || []).forEach(walk); (o.modifier_list_data?.modifiers || []).forEach(walk); };
          objects.forEach(walk);
          const fix = (o) => {
            o.version = (db.get(o.id)?.version || 0) + 1;
            if (o.item_data) {
              o.item_data.categories = o.item_data.categories.map(c => ({ ...c, id: swap[c.id] || c.id }));
              o.item_data.tax_ids = o.item_data.tax_ids.map(id => swap[id] || id);
              o.item_data.modifier_list_info = o.item_data.modifier_list_info.map(i => ({ ...i, modifier_list_id: swap[i.modifier_list_id] || i.modifier_list_id }));
              o.item_data.variations.forEach(v => { v.version = o.version; v.item_variation_data.item_id = o.id; });
            }
            (o.modifier_list_data?.modifiers || []).forEach(m => { m.version = o.version; m.modifier_data.modifier_list_id = o.id; });
            db.set(o.id, o);
          };
          objects.forEach(fix);
          return { objects, id_mappings: mappings };
        }
        throw new Error('unexpected ' + path);
      },
      async get(path) {
        calls.push(path);
        return { objects: [...db.values()] };
      }
    }
  };
}

test('sync creates everything once, then re-sync updates the same IDs (no duplicates)', async () => {
  const sq = fakeSquare();
  const store = memoryStore();
  const first = await syncMenu(sq.client, menu, store);
  const total = countObjects(buildCatalogObjects(menu));
  assert.equal(first.created, total);
  const sizeAfterFirst = sq.db.size;

  const second = await syncMenu(sq.client, menu, store);
  assert.equal(second.created, 0);
  assert.equal(second.updated, total);
  assert.equal(sq.db.size, sizeAfterFirst);
  assert.ok(sq.calls.includes('/v2/catalog/batch-retrieve'));
});

test('an object deleted in Square since the last sync is created again', async () => {
  const sq = fakeSquare();
  const store = memoryStore();
  await syncMenu(sq.client, menu, store);
  const pieId = store.peek()[KEYS.item('key-lime-pie')];
  sq.db.delete(pieId);
  const again = await syncMenu(sq.client, menu, store);
  assert.ok(again.created >= 1);
  assert.notEqual(store.peek()[KEYS.item('key-lime-pie')], pieId);
});

test('verifyCatalog finds price differences', () => {
  const idMap = { [KEYS.item('soda')]: 'S1', [KEYS.modList('soda', 'flavor')]: 'L1' };
  const soda = menu.find(i => i.itemId === 'soda');
  for (const o of soda.modifierGroups[0].options) idMap[KEYS.modifier('soda', 'flavor', o.optionId)] = 'M_' + o.optionId;
  const catalog = { items: [{
    id: 'S1', name: soda.name, variations: [{ price: 999 }],
    modifierLists: [{ id: 'L1', min: 1, modifiers: soda.modifierGroups[0].options.map(o => ({ id: 'M_' + o.optionId, price: 0 })) }]
  }] };
  const problems = verifyCatalog([soda], catalog, idMap);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /price 999 in Square, 325 on menu/);
});

test('updateLocation validates input before calling Square', async () => {
  let sent;
  const client = { put: async (path, body) => { sent = { path, body }; return { location: { id: 'L1', ...body.location } }; } };
  await assert.rejects(updateLocation(client, 'L1', { timezone: 'Eastern' }), /not a valid time zone/);
  await assert.rejects(updateLocation(client, 'L1', {}), /Send name and\/or timezone/);
  const loc = await updateLocation(client, 'L1', { name: 'Harbor Street Tavern', timezone: 'America/New_York' });
  assert.equal(sent.path, '/v2/locations/L1');
  assert.equal(loc.timezone, 'America/New_York');
});
