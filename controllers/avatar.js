var textToSpeech = require('../Utils/tts');
const Conversation = require('../models/conversations');
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { answer } = require('../services/arwin');
const { extractContactFromText, learnContact } = require('../services/contact');
const booking = require('../services/booking');
const OpenAI = require("openai");
const ffmpeg = require("fluent-ffmpeg");
const ffmpegPath = require("@ffmpeg-installer/ffmpeg").path;
ffmpeg.setFfmpegPath(ffmpegPath);
const leads = require('../services/leads');
const { TRANSCRIBE_MODEL } = require('../config/models');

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
          if (conv && learnContact(conv, userMessage)) await conv.save();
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
            booking: conv && booking.enabled() ? booking.forVisitor(conv) : undefined,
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
