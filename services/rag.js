const mongoose = require('mongoose');
const OpenAI = require('openai');
const model = 'text-embedding-3-small';
const collection = () => mongoose.connection.collection('avatar_knowledge');

function chunks(source, text) {
  const parts = [];
  const chars = Array.from(text.trim());
  for (let i = 0; i < chars.length; i += 1050) {
    parts.push({ source, content: chars.slice(i, i + 1200).join('') });
    if (i + 1200 >= chars.length) break;
  }
  return parts;
}

async function embed(input) {
  const client = new OpenAI({ timeout: 8000, maxRetries: 1 });
  const { data } = await client.embeddings.create({ model, input, dimensions: 512 });
  return data.map(item => item.embedding);
}

async function publish(parts, generate = embed, db = collection()) {
  if (!parts.length || parts.length > 500) throw Error('Expected 1–500 knowledge chunks');
  for (let i = 0; i < parts.length; i += 32) {
    const batch = parts.slice(i, i + 32);
    const vectors = await generate(batch.map(p => p.content));
    if (vectors.length !== batch.length) throw Error('Incomplete embeddings');
    batch.forEach((p, j) => { p.vector = vectors[j]; });
  }
  await db.replaceOne({ _id: 'public' }, { model, parts }, { upsert: true });
}

async function retrieve(question, generate = embed, db = collection()) {
  const snapshot = await db.findOne({ _id: 'public', model });
  if (!snapshot) return [];
  const [query] = await generate([question.slice(0, 4000)]);
  // Both embedding vectors are unit length.
  return snapshot.parts.map(({ source, content, vector }) => ({
    source, content, score: vector.reduce((sum, v, i) => sum + v * query[i], 0)
  })).filter(p => p.score >= 0.35).sort((a,b) => b.score - a.score)
    .slice(0, 4).map(({ source, content }) => ({ source, content }));
}

module.exports = { chunks, publish, retrieve };
