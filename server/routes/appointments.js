const express = require('express');
const mongoose = require('mongoose');
const Appointment = require('../models/appointment');
const Conversation = require('../models/conversation');
const Message = require('../models/messages');
const authMiddleware = require('../middleware/authMiddleware');
const { emitToUsers } = require('../utils/socketRooms');

const router = express.Router();

// --------------------------------------------------
// GET /api/appointments
// Fetch all appointments for the logged-in user
// --------------------------------------------------
router.get('/', authMiddleware, async (req, res) => {
  try {
    const appointments = await Appointment.find({
      $or: [
        { host_id: req.user.id },
        { client_id: req.user.id }
      ]
    })
    .populate('host_id', 'name username profile_picture')
    .populate('client_id', 'name username profile_picture')
    .populate('conversation_id')
    .sort({ scheduled_for: 1 });

    res.json(appointments);
  } catch (error) {
    console.error('Fetch appointments error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

// --------------------------------------------------
// POST /api/appointments
// Create appointment offer inside a conversation
// --------------------------------------------------
router.post('/', authMiddleware, async (req, res) => {
  try {
    const { date, time, scheduledFor, title, duration, note } = req.body;
    const conversation_id = req.body.conversation_id || req.body.conversationId;

    if (!conversation_id || (!scheduledFor && (!date || !time))) {
      return res.status(400).json({ message: 'Conversation ID, date and time are required' });
    }

    if (!mongoose.Types.ObjectId.isValid(conversation_id)) {
      return res.status(400).json({ message: 'Invalid conversation ID' });
    }
    if (note !== undefined && typeof note !== 'string') {
      return res.status(400).json({ message: 'Appointment note must be text' });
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

    const scheduledDate = new Date(scheduledFor || `${date}T${time}`);
    if (isNaN(scheduledDate.getTime())) {
      return res.status(400).json({ message: 'Invalid date or time format' });
    }

    if (scheduledDate <= new Date()) {
      return res.status(400).json({ message: 'Appointment must be in the future' });
    }

    const clientId = conversation.participants.find(
      p => p.toString() !== req.user.id
    );

    const appointment = await Appointment.create({
      conversation_id,
      host_id: req.user.id,
      client_id: clientId,
      scheduled_for: scheduledDate,
      title,
      duration,
      note: note ? note.trim() : '',
      status: 'pending',
      reminder_sent: false
    });

    // Create appointment message inside chat
    const message = await Message.create({
      conversation_id,
      sender_id: req.user.id,
      message_type: 'appointment',
      appointment_id: appointment._id,
      message_text: ''
    });

    // Update conversation activity
    await Conversation.updateOne({ _id: conversation_id }, { $max: { last_message_at: message.createdAt } });

    const chatMessage = { ...message.toObject(), appointment_id: appointment.toObject() };
    emitToUsers(req.app.get('io'), conversation.participants, 'receiveMessage', chatMessage);
    res.status(201).json({ ...appointment.toObject(), message: chatMessage });

  } catch (error) {
    if (error instanceof mongoose.Error.ValidationError) {
      return res.status(400).json({ message: error.message });
    }
    console.error('Create appointment error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});


function respondToAppointment(status) {
  return async (req, res) => {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ message: 'Invalid appointment ID' });
      }

      const appointment = await Appointment.findOneAndUpdate(
        { _id: id, client_id: req.user.id, status: 'pending' },
        { $set: { status } },
        { returnDocument: 'after' }
      );

      if (!appointment) {
        const current = await Appointment.findById(id);
        if (!current) return res.status(404).json({ message: 'Appointment not found' });
        if (!current.client_id.equals(req.user.id)) {
          return res.status(403).json({ message: 'Only the recipient can respond to this appointment' });
        }
        return res.status(409).json({ message: `Appointment already ${current.status}` });
      }

      emitToUsers(req.app.get('io'), [appointment.host_id, appointment.client_id], 'appointmentUpdated', appointment);
      res.json({ message: `Appointment ${status}`, appointment });
    } catch (error) {
      console.error('Appointment response error:', error);
      res.status(500).json({ message: 'Server error' });
    }
  };
}

router.put('/:id/accept', authMiddleware, respondToAppointment('accepted'));
router.put('/:id/reject', authMiddleware, respondToAppointment('rejected'));



// --------------------------------------------------
// DELETE /api/appointments/:id
// Cancel an appointment
// --------------------------------------------------
router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: 'Invalid appointment ID' });
    }

    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found' });
    }

    if (appointment.host_id.toString() !== req.user.id) {
      return res.status(403).json({ message: 'Only host can cancel this appointment' });
    }

    appointment.status = 'cancelled';
    await appointment.save();

    emitToUsers(req.app.get('io'), [appointment.host_id, appointment.client_id], 'appointmentUpdated', appointment);

    res.status(200).json({ message: 'Appointment cancelled', appointment });

  } catch (error) {
    console.error('Cancel appointment error:', error);
    res.status(500).json({ message: 'Server error' });
  }
});

module.exports = router;
