const mongoose = require('mongoose');

const conversationSchema = new mongoose.Schema(
  {
    pair_key: String,
    participants: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        }
      ],
      validate: {
        validator: function (val) {
          return val.length === 2;
        },
        message: 'A conversation must have exactly 2 participants',
      },
      index: true
    },

    last_message_at: {
      type: Date,
      default: Date.now,
    }
  },
  {
    timestamps: true
  }
);

conversationSchema.index({ pair_key: 1 }, {
  unique: true,
  partialFilterExpression: { pair_key: { $type: 'string' } },
});

conversationSchema.statics.findOrCreateDirect = async function (firstUser, secondUser) {
  const participants = [String(firstUser), String(secondUser)].sort();
  const pair_key = participants.join(':');
  // Older conversations predate the pair key. Reuse their history.
  const existing = await this.findOne({ participants: { $all: participants } }).sort({ last_message_at: -1, _id: -1 });
  if (existing) return { conversation: existing, created: false };

  try {
    const conversation = await this.create({ participants, pair_key });
    return { conversation, created: true };
  } catch (error) {
    if (error.code !== 11000) throw error;
    const conversation = await this.findOne({ pair_key });
    if (!conversation) throw error;
    return { conversation, created: false };
  }
};

module.exports = mongoose.model('Conversation', conversationSchema);
