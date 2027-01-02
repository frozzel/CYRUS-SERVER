
const mongoose = require('mongoose');
const { Schema } = mongoose;

const messageSchema = new Schema({
	role: { type: String, enum: ['user', 'ai'], required: true },
	text: { type: String, required: true },
	timestamp: { type: Date, default: Date.now },
	meta: { type: Schema.Types.Mixed }
}, { _id: false });

const ConversationSchema = new Schema({
	conversationsId: { type: String, required: true, unique: true, index: true },
	channel: { type: String, enum: ['phone'] }, // missing: the website chat
	messages: { type: [messageSchema], default: [] },
	contact: {
		name: { type: String },
		email: { type: String },
		phone: { type: String }, 
        company: { type: String },
        projectGoals: { type: String },
        budget: { type: String },
        timeLine: { type: String }
	},
	hubspotLeadId: { type: String, default: null },
	// How far services/leads.js got with this lead
	lead: {
		readyAt: Date, // when an email or phone number first came in
		createdContact: Boolean, // false: the contact was already in HubSpot
		noteId: String,
		savedMessages: Number, // how much of the chat the HubSpot note covers
		tries: Number,
		nextTry: Date,
		claimedUntil: Date
	},
	// The consultation call (services/booking.js)
	booking: {
		offered: { type: [Date], default: undefined }, // the last times she offered
		asked: String, // the time and details that were read back, waiting for a yes
		askedAt: Number,
		status: { type: String, enum: ['booking', 'booked', 'failed', 'unsure', 'cancelled', 'past'] },
		start: Date,
		bookedAt: Date,
		eventId: String
	},
	notificationAcceptedAt: Date,
	converted: { type: Boolean, default: false },
	expiresAt: { type: Date, default: () => new Date(Date.now() + 60 * 24 * 60 * 60 * 1000) }
}, { timestamps: true });

ConversationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

ConversationSchema.methods.markConverted = function(hubspotId) {
	this.converted = true;
	if (hubspotId) this.hubspotLeadId = hubspotId;
	this.expiresAt = undefined;
	return this.save();
};

ConversationSchema.methods.addMessage = function(role, text, meta) {
	this.messages.push({ role, text, meta, timestamp: new Date() });
	return this.save();
};

module.exports = mongoose.models.Conversation || mongoose.model('Conversation', ConversationSchema);

