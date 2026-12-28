const express = require('express');
const mongoose = require('mongoose');
const Request = require('../models/Request');
const Conversation = require('../models/conversation');
const User = require('../models/User');
const authMiddleware = require('../middleware/authMiddleware');
const { emitToUsers } = require('../utils/socketRooms');

const router = express.Router();
const awaitingResponse = { $in: ['pending', 'accepting'] };
const validId = (id) => typeof id === 'string' && mongoose.isObjectIdOrHexString(id);

// Get connection status between current user and target user
router.get('/status/:userId', authMiddleware, async (req, res) => {
  try {
    const currentUserId = req.user.id;
    if (!validId(req.params.userId)) return res.status(400).json({ message: 'Invalid user ID' });
    const targetUserId = req.params.userId.toLowerCase();

    if (currentUserId === targetUserId) {
      return res.json({ status: 'self' });
    }

    const conversation = await Conversation.findOne({
      participants: { $all: [currentUserId, targetUserId] }
    });

    if (conversation) {
      return res.json({ status: 'connected', conversationId: conversation._id });
    }

    const request = await Request.findOne({
      $or: [
        { from_user: currentUserId, to_user: targetUserId },
        { from_user: targetUserId, to_user: currentUserId }
      ],
      status: awaitingResponse,
    });

    if (request) {
      if (request.from_user.toString() === currentUserId) {
        return res.json({ status: 'pending_sent', requestId: request._id });
      } else {
        return res.json({ status: 'pending_received', requestId: request._id });
      }
    }

    res.json({ status: 'none' });
  } catch (error) {
    console.error("Get request status error:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Get incoming pending requests for current user
router.get('/incoming', authMiddleware, async (req, res) => {
  try {
    const requests = await Request.find({
      to_user: req.user.id,
      status: awaitingResponse,
    })
    .populate('from_user', 'name username profile_picture')
    .sort({ updatedAt: -1 });

    res.json(requests);
  } catch (error) {
    console.error("Get incoming requests error:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Send a friend request
router.post('/send', authMiddleware, async (req, res) => {
  try {
    if (!validId(req.body?.to_user)) return res.status(400).json({ message: 'Invalid user ID' });
    const to_user = req.body.to_user.toLowerCase();
    const currentUserId = req.user.id;

    if (to_user === currentUserId) {
      return res.status(400).json({ message: "Cannot send request to yourself" });
    }
    if (!await User.exists({ _id: to_user })) return res.status(404).json({ message: 'User not found' });

    const existingConversation = await Conversation.findOne({
      participants: { $all: [currentUserId, to_user] }
    });
    if (existingConversation) {
      return res.status(400).json({ message: "Already connected" });
    }

    const existingRequest = await Request.findOne({
      $or: [
        { from_user: currentUserId, to_user },
        { from_user: to_user, to_user: currentUserId }
      ],
      status: { $in: ['pending', 'accepting', 'accepted'] },
    });

    if (existingRequest) {
      return res.status(400).json({ message: "Request already exists or accepted" });
    }

    const newRequest = await Request.findOneAndUpdate(
      { from_user: currentUserId, to_user, status: 'rejected' },
      { $set: { status: 'pending', active_pair_key: [currentUserId, to_user].sort().join(':') } },
      { upsert: true, returnDocument: 'after' }
    );

    await newRequest.populate('from_user', 'name username profile_picture');

    emitToUsers(req.app.get('io'), [to_user], 'new_request', newRequest);

    res.status(201).json(newRequest);
  } catch (error) {
     if (error.code === 11000) {
       return res.status(400).json({ message: "Request already exists." });
     }
    console.error("Send request error:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Accept a friend request
router.put('/:id/accept', authMiddleware, async (req, res) => {
  try {
    const requestId = req.params.id;
    const currentUserId = req.user.id;
    if (!validId(requestId)) return res.status(400).json({ message: 'Invalid request ID' });

    // Claim the response before creating the conversation. If interrupted,
    // accepting again resumes the same operation against the unique user pair.
    const request = await Request.findOneAndUpdate(
      { _id: requestId, to_user: currentUserId, status: awaitingResponse },
      { $set: { status: 'accepting' } },
      { returnDocument: 'after' }
    ) || await Request.findOne({ _id: requestId, to_user: currentUserId, status: 'accepted' });

    if (!request) {
      return res.status(404).json({ message: "Request not found or not pending" });
    }

    const { conversation } = await Conversation.findOrCreateDirect(request.from_user, request.to_user);
    const accepted = await Request.findOneAndUpdate(
      { _id: requestId, status: 'accepting' }, { $set: { status: 'accepted' } }, { returnDocument: 'after' }
    ).populate('from_user to_user', 'name username profile_picture');

    if (accepted) {
      const io = req.app.get('io');
      emitToUsers(io, [request.from_user], 'request_accepted', { request: accepted, conversation });
      emitToUsers(io, [request.to_user], 'conversationUpdated', { id: conversation.id });
    }

    res.json({ message: "Request accepted", conversationId: conversation._id });
  } catch (error) {
    console.error("Accept request error:", error);
    res.status(500).json({ message: "Server error" });
  }
});

// Reject a friend request
router.put('/:id/reject', authMiddleware, async (req, res) => {
  try {
    const requestId = req.params.id;
    const currentUserId = req.user.id;
    if (!validId(requestId)) return res.status(400).json({ message: 'Invalid request ID' });

    const request = await Request.findOneAndUpdate(
      { _id: requestId, to_user: currentUserId, status: 'pending' },
      { $set: { status: 'rejected' }, $unset: { active_pair_key: '' } },
      { returnDocument: 'after' }
    );

    if (!request) {
      return res.status(404).json({ message: "Request not found or not pending" });
    }

    emitToUsers(req.app.get('io'), [request.from_user, request.to_user], 'request_rejected', { requestId });

    res.json({ message: "Request rejected" });
  } catch (error) {
    console.error("Reject request error:", error);
    res.status(500).json({ message: "Server error" });
  }
});

module.exports = router;
