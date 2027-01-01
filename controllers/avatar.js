var textToSpeech = require('../Utils/tts');
const Conversation = require('../models/conversations');
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { answer } = require('../services/arwin');
const OpenAI = require("openai");
const ffmpeg = require("fluent-ffmpeg");
const ffmpegPath = require("@ffmpeg-installer/ffmpeg").path;
ffmpeg.setFfmpegPath(ffmpegPath);
const leads = require('../services/leads');
const { TRANSCRIBE_MODEL } = require('../config/models');

// Simple contact & lead extractor: name, email, phone, projectGoals, budget, timeline
const extractContactFromText = (text) => {
  if (!text || typeof text !== 'string') return {};
  const out = {};
  // email (robust, supports normal and "name at domain dot com" patterns)
  let emailMatch = text.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);

  // handle common spoken formats like "name at domain dot com"
  if (!emailMatch) {
    const spokenEmail = text.match(/([A-Za-z0-9._%+-]+)(?:\s+at\s+|\s*@\s*)([A-Za-z0-9.-]+)(?:\s+dot\s+|\s*\.\s*)([A-Za-z]{2,})\b/i);
    // Avoid interpreting "visit us at example.org" as a visitor address.
    const prefix = spokenEmail && text.slice(0, spokenEmail.index).trim();
    if (spokenEmail && (!prefix || /\be-?mail\b/i.test(prefix) || /@|\sdot\s/i.test(spokenEmail[0]))) {
      const local = spokenEmail[1];
      const domain = `${spokenEmail[2]}.${spokenEmail[3]}`;
      emailMatch = [`${local}@${domain}`];
    }
  }

  if (!emailMatch) {
    // fallback: look for any token containing @
    const token = text.split(/\s|,|;|\(|\)/).find(t => t && t.includes('@'));
    if (token) {
      // strip trailing punctuation
      const cleaned = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      const m = cleaned.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);
      if (m) emailMatch = m;
    }
  }

  if (emailMatch) {
    out.email = (Array.isArray(emailMatch) ? emailMatch[0] : emailMatch[0]).toLowerCase();
  }
  // phone (captures many common formats)
  // Ten digits or more: a shorter one can't be called back, and is often a price or an order number.
  const phone = (text.match(/(\+?\d{1,3}[\s-]?)?(?:\(?\d{3}\)?[\s.-]?)?\d{3}[\s.-]?\d{4}/g) || []).map((p) => p.replace(/[^0-9+]/g, '')).find((p) => p.replace('+', '').length >= 10);
  if (phone) out.phone = phone;
  // name heuristics: "my name is", "i'm", "i am", "this is"
  // The name itself must be capitalized, or "I'm looking for a website" becomes a visitor called "looking for".
  const nameMatch = text.match(/\b(?:[Mm]y name(?: is|['’]s)|[Ii]['’]m|[Ii] am|[Tt]his is)\s+(\p{Lu}[\p{L}’'-]+(?:\s+\p{Lu}[\p{L}’'-]+){0,3})/u);
  if (nameMatch) out.name = nameMatch[1].trim();


  // project goals: look for common phrases
  const goalsMatch = text.match(/(?:project goals|project is|we (?:want|need|'re looking to|are looking to)|looking to|we'd like to)\s+([^\.\n\,]{10,200})/i);
  if (goalsMatch) out.projectGoals = goalsMatch[1].trim();

  // budget: $ or something with 'budget'
  const budgetMatch = text.match(/\$\s?[0-9,.]+k?|budget(?: is|:)\s*\$?([0-9,.]+k?)/i);
  if (budgetMatch) out.budget = (budgetMatch[0] || budgetMatch[1]).trim();

  // timeline: within/in/by X days/weeks/months or 'by <month/year>'
  const timelineMatch = text.match(/(?:within|in|by)\s+(\d+\s+(?:days?|weeks?|months?|years?))/i) || text.match(/by\s+([A-Z][a-z]+\s+\d{4})/i);
  if (timelineMatch) out.timeline = timelineMatch[1] || timelineMatch[0];

  return out;
};

////////// Intro Text to Speech //////////

exports.introTTS = async (req, res, next) => {
    console.log('TTS Request:', req.body.text, req.body.conversationsId);
    const text = req.body.text;
    textToSpeech(text, req.body.voice)
    
    .then(async result => {
    //   console.log('TTS Result:', result);
      try {
        const conversationsId = req.body.conversationsId;
        console.log('Conversation ID:', conversationsId);
        if (conversationsId) {
          let conv = await Conversation.findOne({ conversationsId });
          if (conv && typeof conv.addMessage === 'function') {
            console.log('Appending AI message to conversation');
            await conv.addMessage('ai', text);
          } else {
            console.log('No conversation found — creating new conversation with provided ID');
            conv = new Conversation({
              conversationsId,
              messages: [{ role: 'ai', text }],
              contact: {
                name: req.body.name || undefined,
                email: req.body.email || undefined,
                phone: req.body.phone || undefined,
                
              }
            });
            await conv.save();
          }
        }
      } catch (e) {
        console.error('Failed to append or create conversation:', e);
      }
      res.json(result);    
    })
    .catch(err => {
      res.json({error: 'TTS conversion failed', details: err.message});
    });
};

////////// ChatGPT API //////////



exports.chatGpt = async (req, res) => {
    // try {
        const userMessage  = req.body.text;
        if (typeof userMessage !== 'string' || !userMessage.trim()) {
          return res.status(400).json({ error: 'User message is required.' });
        }

        // If client provided a conversationsId, find it and append the user message
        let conv = null;
        try {
          const conversationsId = req.body.conversationsId || req.body.conversationId;
          if (conversationsId) {
            conv = await Conversation.findOne({ conversationsId });
            if (!conv) conv = new Conversation({ conversationsId });
            if (conv && typeof conv.addMessage === 'function') {
              await conv.addMessage('user', userMessage);
            }
          }
        } catch (e) {
          console.error('Failed to append user message to conversation:', e);
        }

        // Extract contact and lead info from the user's message and persist to conversation
        try {
          if (conv) {
            const found = extractContactFromText(userMessage);
            const previous = conv.messages.at(-2);
            if (!found.name && previous?.role === 'ai' &&
                /\bname\b/i.test(previous.text) && !/\b(?:company|business|domain|brand|product|store|site|website)(?:['’]s)? name\b|\bname of\b/i.test(previous.text) &&
                /^[\p{L}’'-]+(?: +[\p{L}’'-]+){0,3}[.!]?$/u.test(userMessage.trim()) &&
                !/^(yes|yeah|yep|no|nope|not|none|sure|okay|ok|thanks|thank|i|my|why|what|how|who|can|do|is|later|skip|never|hello|hi|hey|just|maybe)\b/i.test(userMessage.trim())) {
              found.name = userMessage.trim().replace(/[.!]$/, '');
            }
            let changed = false;
            conv.contact = conv.contact || {};
            if (found.name && !conv.contact.name) { conv.contact.name = found.name; changed = true; }
            if (!found.email && !conv.contact.email) {
              // Recover previously missed explicit email statements from the visitor only.
              for (const message of [...conv.messages].reverse()) {
                if (message.role !== 'user' || !/\bmy email(?: address)? is\b/i.test(message.text)) continue;
                found.email = extractContactFromText(message.text.split(/\bmy email(?: address)? is\b/i).pop()).email;
                break;
              }
            }
            // The latest one counts, so a visitor can correct a typo. "Visit us at example dot com" is no correction.
            if (found.email && found.email !== conv.contact.email && (!conv.contact.email || userMessage.includes('@'))) { conv.contact.email = found.email; changed = true; }
            if (found.phone && found.phone !== conv.contact.phone) { conv.contact.phone = found.phone; changed = true; }
            // additional lead fields stored under contact to match schema
            if (found.projectGoals && !conv.contact.projectGoals) { conv.contact.projectGoals = found.projectGoals; changed = true; }
            if (found.budget && !conv.contact.budget) { conv.contact.budget = found.budget; changed = true; }
            if (found.timeline && !conv.contact.timeLine) { conv.contact.timeLine = found.timeline; changed = true; }
            if (changed) {
              await conv.save();
            }
          }
        } catch (e) {
          console.error('Failed to extract or save contact/lead info:', e);
        }

        // Determine missing lead fields so the AI can ask for them
        let missingFields = [];
        try {
          if (conv) {
            const need = ['name','email','phone','projectGoals','budget','timeline'];
            need.forEach(key => {
              if (key === 'name' || key === 'email' || key === 'phone') {
                if (!conv.contact || !conv.contact[key]) missingFields.push(key);
              } else if (key === 'timeline') {
                if (!conv.contact || !conv.contact.timeLine) missingFields.push(key);
              } else {
                if (!conv.contact || !conv.contact[key]) missingFields.push(key);
              }
            });
          }
        } catch (e) {
          console.error('Failed to compute missingFields:', e);
        }

        let reply;
        try {
          ({ reply } = await answer({
            question: userMessage,
            history: conv?.messages || [],
            missingFields,
            conversationsId: conv?.conversationsId,
            name: conv?.contact?.name || extractContactFromText(userMessage).name
          }));
        } catch (err) {
          console.error('OpenAI API error:', err.response ? err.response.data : err.message);
          return res.status(500).json({ error: 'OpenAI API request failed', details: err.response ? err.response.data : err.message });
        }

        // Append AI reply to conversation if found
        try {
          if (conv && typeof conv.addMessage === 'function') {
            await conv.addMessage('ai', reply);
          }
        } catch (e) {
          console.error('Failed to append AI reply to conversation:', e);
        }

        // Runs beside the voice, so the visitor doesn't wait for HubSpot or the email.
        const leadSent = leads.afterTurn(conv);

        // Convert reply to speech and return
        try {
          const ttsResult = await textToSpeech(reply, req.body.voice);
          // reply text is included so the site can show it under the avatar
          res.json({ ...ttsResult, reply });
        } catch (err) {
          res.json({ error: 'TTS conversion failed', details: err.message });
        }
        await leadSent;

};

// Simple endpoint to test email configuration
exports.testEmail = async (req, res) => {
  try {
    const to = process.env.NOTIFICATION_EMAIL || process.env.EMAIL_USER;
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS || !to) {
      return res.status(400).json({
        error: "Missing email environment variables",
        details: "EMAIL_USER, EMAIL_PASS, and NOTIFICATION_EMAIL (or EMAIL_USER as fallback) must be set",
      });
    }

    const info = await leads.transporter.sendMail({
      from: process.env.EMAIL_USER,
      to,
      subject: "Cyrus Server Test Email",
      text: "This is a test email from the Cyrus avatar server to verify SMTP configuration.",
    });

    console.log("Test email sent:", info.response || info.messageId);
    return res.json({ success: true, messageId: info.messageId, response: info.response });
  } catch (err) {
    console.error("Test email failed:", err);
    return res.status(500).json({ error: "Test email failed", details: err.message });
  }
};


// store uploads temporarily
const upload = multer({ dest: "uploads/" });

// Whisper route handler
exports.speechToText = [
  upload.single("audio"),
  async (req, res) => {
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

    if (!req.file) {
      return res.status(400).json({ error: "No audio file uploaded" });
    }

    const inputPath = req.file.path;
    const wavPath = `${inputPath}.wav`;

    try {
      // 💿 Convert webm → wav
      await new Promise((resolve, reject) => {
        ffmpeg(inputPath)
          .toFormat("wav")
          .on("error", reject)
          .on("end", resolve)
          .save(wavPath);
      });

      // Send the converted file to Whisper
      const response = await openai.audio.transcriptions.create({
        file: fs.createReadStream(wavPath),
        model: TRANSCRIBE_MODEL,
      });

      // Cleanup temp files
      fs.unlinkSync(inputPath);
      fs.unlinkSync(wavPath);
      console.log("Transcription Result:", response.text);
      res.json({ text: response.text });
    } catch (err) {
      console.error("Speech to text error:", err);
      res.status(500).json({ error: "Speech recognition failed", details: err.message });
    }
  },
];
