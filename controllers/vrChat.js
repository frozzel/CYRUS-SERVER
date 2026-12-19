// Chat endpoint for the Meta-Verse VR demo (moved here from the retired
// uni-server). Same request/response shape as before:
//   POST /api/chatgpt/generate-response  { userMessage }  ->  { reply }
// Stateless, no database, no leads.
const OpenAI = require('openai');
const { CHAT_MODEL, REASONING_EFFORT } = require('../config/models');

const MAX_INPUT = 1000;
const SYSTEM_PROMPT =
  'You are a friendly AI guide inside a 3D virtual world. Visitors speak to you and hear your reply read aloud, ' +
  'so keep answers short (1-3 sentences), conversational, and free of lists, markdown or emoji.';

let client;
function openai() {
  client = client || new OpenAI({ timeout: 20000, maxRetries: 1 });
  return client;
}

exports.generateResponse = async (req, res) => {
  const userMessage = String(req.body?.userMessage || '').trim();
  if (!userMessage) return res.status(400).json({ error: 'User message is required.' });
  if (userMessage.length > MAX_INPUT) return res.status(400).json({ error: `Message is too long (max ${MAX_INPUT} characters).` });

  try {
    const completion = await openai().chat.completions.create({
      model: CHAT_MODEL,
      reasoning_effort: REASONING_EFFORT,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userMessage }
      ]
    });
    return res.json({ reply: completion.choices[0].message.content || '' });
  } catch (err) {
    console.error('VR chat failed:', err.status || '', err.message);
    return res.status(500).json({ error: 'Sorry, I could not answer right now.' });
  }
};
