// OpenAI model settings in one place. Override any of these with environment
// variables (e.g. on DigitalOcean) without a code change.
//
// GPT-4o / GPT-4o mini / GPT-4.1 / GPT-4.1 mini are removed from the API on
// Jan 14, 2027; OpenAI's recommended replacement is gpt-6-luna.
// whisper-1 and gpt-4o-mini-transcribe are removed Feb 26, 2027; replacement
// is gpt-transcribe.
//
// gpt-6-luna only allows function calling through Chat Completions with
// reasoning_effort "none", which is also the fastest setting for live voice.
module.exports = {
  CHAT_MODEL: process.env.OPENAI_CHAT_MODEL || 'gpt-6-luna',
  SUMMARY_MODEL: process.env.OPENAI_SUMMARY_MODEL || 'gpt-6-luna',
  TRANSCRIBE_MODEL: process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-transcribe',
  REASONING_EFFORT: process.env.OPENAI_REASONING_EFFORT || 'none'
};
