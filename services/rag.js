const mongoose = require('mongoose');
const OpenAI = require('openai');
const model = 'text-embedding-3-small';
const collection = () => mongoose.connection.collection('avatar_knowledge');
// "public" is what visitors get. "draft" is for testing new knowledge first.
const snapshotId = () => (process.env.KNOWLEDGE_SNAPSHOT === 'draft' ? 'draft' : 'public');

const MAX = 1200; // characters in one piece
const OVERLAP = 150;
const CLOSE_ENOUGH = 0.25; // how alike a question and a piece must be, from 0 to 1
const MOST = 5; // for the question itself, and again for the question with the chat before it
const ALWAYS = 'Basics'; // the section that goes with every question

function split(text) {
  const parts = [];
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i += MAX - OVERLAP) {
    parts.push(chars.slice(i, i + MAX).join(''));
    if (i + MAX >= chars.length) break;
  }
  return parts;
}

// One piece per "## heading", or per "**Question?**" in an FAQ, so a price stays
// with its service. Each piece starts with where it came from.
function chunks(source, text) {
  const title = (/^# (.+)$/m.exec(text)?.[1] || '').replace(/^.*?: /, '').trim();
  const sections = [];
  let heading = '';
  let lines = [];
  const close = () => {
    const body = lines.join('\n').trim();
    if (body) sections.push({ heading, body });
    lines = [];
  };
  for (const line of text.trim().split(/\r?\n/)) {
    if (/^# /.test(line)) continue;
    if (/^## /.test(line)) { close(); heading = line.slice(3).trim(); continue; }
    if (/^\*\*[^*]+\?\*\*\s*$/.test(line)) close();
    lines.push(line);
  }
  close();
  return sections.flatMap(({ heading: name, body }) => split(body).map((piece) => {
    const from = [title, name].filter(Boolean).join(' > ');
    return { source, content: from ? `${from}\n${piece}` : piece, ...(name === ALWAYS && { always: true }) };
  }));
}

async function embed(input) {
  const client = new OpenAI({ timeout: 8000, maxRetries: 1 });
  const { data } = await client.embeddings.create({ model, input, dimensions: 512 });
  return data.map(item => item.embedding);
}

async function publish(parts, generate = embed, db = collection(), id = 'public') {
  if (!parts.length || parts.length > 500) throw Error('Expected 1–500 knowledge chunks');
  for (let i = 0; i < parts.length; i += 32) {
    const batch = parts.slice(i, i + 32);
    const vectors = await generate(batch.map(p => p.content));
    if (vectors.length !== batch.length) throw Error('Incomplete embeddings');
    batch.forEach((p, j) => { p.vector = vectors[j]; });
  }
  if (id === 'public') { // keep the one it replaces, for undo()
    const current = await db.findOne({ _id: 'public' });
    if (current) await db.replaceOne({ _id: 'previous' }, { model: current.model, parts: current.parts }, { upsert: true });
  }
  await db.replaceOne({ _id: id }, { model, parts }, { upsert: true });
}

// Puts back the knowledge from before the last publish.
async function undo(db = collection()) {
  const previous = await db.findOne({ _id: 'previous' });
  if (!previous) throw Error('There is no earlier knowledge to go back to');
  await db.replaceOne({ _id: 'public' }, { model: previous.model, parts: previous.parts }, { upsert: true });
  return previous.parts.length;
}

// context: what was just said, so "how long does that take?" finds the right service.
async function retrieve(question, generate = embed, db = collection(), { context } = {}) {
  const snapshot = await db.findOne({ _id: snapshotId(), model });
  if (!snapshot) return [];
  const asked = [question.slice(0, 4000)];
  if (context) asked.push(`${context.slice(-800)}\n${question}`.slice(0, 4000));
  const queries = await generate(asked);
  // Both embedding vectors are unit length.
  const alike = (vector, query) => vector.reduce((sum, v, i) => sum + v * query[i], 0);
  const best = query => snapshot.parts.filter(p => !p.always).map(part => ({ part, score: alike(part.vector, query) }))
    .filter(p => p.score >= CLOSE_ENOUGH).sort((a, b) => b.score - a.score).slice(0, MOST).map(p => p.part);
  // Each search keeps its own places. In one shared list, a long chat pushes out
  // the pieces that answer a short question.
  const found = new Set([...snapshot.parts.filter(p => p.always), ...queries.flatMap(best)]);
  return [...found].map(({ source, content }) => ({ source, content }));
}

module.exports = { chunks, publish, retrieve, undo };
