// npm run hubspot:check            Does the key work? Changes nothing.
// npm run hubspot:check -- --write Also saves a test lead twice, checks that there
//                                  is only one, then moves it to HubSpot's recycling bin.
require('dotenv').config({ quiet: true });
const hubspot = require('../services/hubspot');

const HELP = {
  401: 'HubSpot does not accept the key. Copy it again into HUBSPOT_TOKEN in .env',
  403: 'The key is missing a permission. It needs crm.objects.contacts.read, crm.objects.contacts.write and crm.objects.owners.read'
};
const step = async (label, run) => {
  try {
    const note = await run();
    console.log(`✅ ${label}${note ? `: ${note}` : ''}`);
  } catch (err) {
    console.log(`❌ ${label}`);
    const status = err.response?.status;
    throw new Error(HELP[status] || (err.response ? `${status} ${err.response.data?.message || ''}` : err.message));
  }
};

async function main() {
  if (!hubspot.enabled()) throw new Error('HUBSPOT_TOKEN is missing in .env');
  const email = `arwin-test-${Date.now()}@cyrusgroupinnovations.com`;
  await step('Reads contacts', async () => { await hubspot.findByEmail(email); });
  await step('Reads owners', async () => {
    const owners = await hubspot.listOwners();
    const wanted = process.env.HUBSPOT_OWNER_ID;
    if (wanted && !owners.some((o) => String(o.id) === wanted)) throw new Error('HUBSPOT_OWNER_ID is not in this account. Use one of these ids, or delete that line: ' + owners.map((o) => `${o.id} (${o.email})`).join(', '));
    return owners.map((o) => `${o.id} (${o.email})`).join(', ') || 'none yet';
  });
  if (!process.argv.includes('--write')) return console.log('\nThe key works. Add -- --write to save and remove a test lead.');

  let id;
  try {
    let noteId;
    await step('Creates a lead', async () => {
      const saved = await hubspot.saveContact({ name: 'Arwin Test', email });
      id = saved.id;
      if (!saved.created) throw new Error('It says that the contact already existed');
    });
    await step('Adds the note', async () => { noteId = await hubspot.saveNote(id, 'Website chat with Arwin\n\nThis is a test.'); });
    await step('Updates the note', async () => { if (await hubspot.saveNote(id, 'Website chat with Arwin\n\nThis is a test, updated.', noteId) !== noteId) throw new Error('It made a second note'); });
    await step('Same email again makes no second contact', async () => {
      const again = await hubspot.saveContact({ name: 'Someone Else', email, phone: '4705550100' });
      if (again.id !== id || again.created) throw new Error('It made a second contact');
      const { properties } = await hubspot.findByEmail(email);
      if (properties.firstname !== 'Arwin' || !properties.phone) throw new Error('It should add the phone number and keep the name');
      return 'phone number added, name kept';
    });
  } finally {
    if (id) await step('Moves the test lead to the recycling bin', async () => { await hubspot.removeContact(id); });
  }
  console.log('\nHubSpot is ready for leads.');
}

main().catch((err) => { console.error(`\n${err.message}`); process.exitCode = 1; });
