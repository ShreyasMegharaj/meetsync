const express = require('express');
const mongoose = require('mongoose');
const Message = require('../models/messages');
const Conversation = require('../models/conversation');
const authMiddleware = require('../middleware/authMiddleware');
const { emitToUsers } = require('../utils/socketRooms');

const router = express.Router();

/*
GET /api/messages/:conversationId
Fetch all messages for a conversation
*/
router.get('/:conversationId', authMiddleware, async (req, res) => {
  try {
    const { conversationId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(conversationId)) {
      return res.status(400).json({ message: 'Invalid conversation ID' });
    }

    const conversation = await Conversation.findById(conversationId);

    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isParticipant = conversation.participants.some(
      p => p.toString() === req.user.id
    );

    if (!isParticipant) {
      return res.status(403).json({ message: 'Access denied' });
    }

    const messages = await Message.find({ conversation_id: conversationId })
      .populate('sender_id', 'name username profile_picture')
      .populate({
        path: 'appointment_id',
        populate: [
          { path: 'host_id', select: 'name username profile_picture' },
          { path: 'client_id', select: 'name username profile_picture' }
        ]
      })
      .sort({ createdAt: 1, _id: 1 });

    res.status(200).json(messages);

  } catch (error) {
    console.error('Get messages error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});


/*
POST /api/messages
Send a message
*/
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { conversation_id, message_text, message_type, image_url, client_message_id } = req.body;

    if (!conversation_id) {
      return res.status(400).json({ message: 'Conversation ID is required' });
    }

    if (!mongoose.Types.ObjectId.isValid(conversation_id)) {
      return res.status(400).json({ message: 'Invalid conversation ID' });
    }

    const type = message_type || 'text';
    if (!['text', 'image'].includes(type)) {
      return res.status(400).json({ message: 'Invalid message type' });
    }
    if (client_message_id !== undefined &&
        (typeof client_message_id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(client_message_id))) {
      return res.status(400).json({ message: 'Invalid client message ID' });
    }

    // Validate based on type
    if (type === 'text') {
      if (typeof message_text !== 'string' || !message_text.trim()) {
        return res.status(400).json({ message: 'Message text is required for text messages' });
      }
      if (message_text.trim().length > 1000) {
        return res.status(400).json({ message: 'Message cannot exceed 1000 characters' });
      }
    } else if (type === 'image') {
      if (typeof image_url !== 'string' || !image_url) {
        return res.status(400).json({ message: 'Image data is required for image messages' });
      }
      // ~2MB base64 limit
      if (image_url.length > 2800000) {
        return res.status(400).json({ message: 'Image is too large. Max ~2MB.' });
      }
    }

    const conversation = await Conversation.findById(conversation_id);

    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    const isParticipant = conversation.participants.some(
      p => p.toString() === req.user.id
    );

    if (!isParticipant) {
      return res.status(403).json({ message: 'Access denied' });
    }

    const messageData = {
      conversation_id,
      sender_id: req.user.id,
      message_type: type,
    };
    if (client_message_id) messageData.client_message_id = client_message_id;

    if (type === 'text') {
      messageData.message_text = message_text.trim();
    } else if (type === 'image') {
      messageData.image_url = image_url;
      messageData.message_text = typeof message_text === 'string' && message_text.trim()
        ? message_text.trim() : '📷 Image';
    }

    let message;
    let created = true;
    try {
      message = await Message.create(messageData);
    } catch (error) {
      if (error.code !== 11000 || !client_message_id) throw error;
      message = await Message.findOne({ conversation_id, sender_id: req.user.id, client_message_id });
      if (!message) throw error;
      created = false;
    }

    // Publish the stored message as soon as it exists. History can recover a missed event.
    if (created) {
      emitToUsers(req.app.get('io'), conversation.participants, 'receiveMessage', message);
    }

    await Promise.all([
      Conversation.updateOne({ _id: conversation_id }, { $max: { last_message_at: message.createdAt } })
        .catch((error) => console.error('Update conversation activity error:', error)),
      message.populate('sender_id', 'name username profile_picture')
        .catch((error) => console.error('Populate message sender error:', error)),
    ]);

    res.status(created ? 201 : 200).json(message);

  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
