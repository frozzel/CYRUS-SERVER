// After a call with Arwin: counts the minutes and turns the call into a lead, like a website chat.
const Conversation = require('../models/conversations');
const leads = require('../services/leads');

// Someone who said one thing and hung up is not a lead, unless they left a detail or the line failed.
function worthSaving(conv, { spam, failed }) {
  if (spam) return false;
  const c = conv.contact || {};
  const said = conv.messages.filter((m) => m.role === 'user').length;
  return Boolean(c.name || c.email || c.company || c.projectGoals) || said >= 2 || (failed && said > 0);
}

// HubSpot can only be searched by email, so a caller without one is matched to their last call by number.
async function knownContact(conv) {
  if (conv.hubspotLeadId || conv.contact?.email || !conv.contact?.phone) return null;
  const last = await Conversation.findOne({ channel: 'phone', 'contact.phone': conv.contact.phone, hubspotLeadId: { $ne: null }, conversationsId: { $ne: conv.conversationsId } }).sort({ createdAt: -1 }).select('hubspotLeadId');
  return last?.hubspotLeadId || null;
}

async function finishCall({ callSid, store, brain, minutes, spam, failed }) {
  const conv = brain?.conv;
  const lead = conv && worthSaving(conv, { spam, failed });
  await store.update(callSid, { minutes, outcome: spam ? 'spam' : lead ? 'lead' : 'nothing said' }).catch((err) => console.error('Company call minutes not saved:', err.message));
  if (!lead) return;
  if (!leads.reachable(conv.contact)) return console.warn('A caller hid their number and left no other way to reach them');
  // From here on, services/leads.js tries again by itself if the email or HubSpot fails.
  const known = await knownContact(conv).catch(() => null);
  await Conversation.updateOne({ conversationsId: conv.conversationsId }, { $set: { 'lead.readyAt': new Date(), ...(known && { hubspotLeadId: known, 'lead.createdContact': false }) } });
  await leads.send(conv.conversationsId);
}

module.exports = { finishCall, worthSaving };
