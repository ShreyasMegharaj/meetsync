const dotenv = require('dotenv');
dotenv.config();

// ── Validate required environment variables early ──────────────────────────
const REQUIRED_ENV = ['MONGO_URI', 'JWT_SECRET'];
const missing = REQUIRED_ENV.filter(k => !process.env[k]);
if (missing.length > 0) {
  console.error('❌ FATAL: Missing required environment variables:', missing.join(', '));
  console.error('👉 If deploying on Render, set these in: Dashboard → Your Service → Environment → Add Environment Variable');
  console.error('   MONGO_URI  = your MongoDB Atlas connection string');
  console.error('   JWT_SECRET = a random secret string (e.g. openssl rand -base64 32)');
  process.exit(1);
}

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const Message = require('./models/messages');
const Conversation = require('./models/conversation');
const Request = require('./models/Request');
const registerPresence = require('./utils/presence');

const startReminderJob = require('./scheduler/reminder');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const conversationRoutes = require('./routes/conversations');
const messageRoutes = require('./routes/messages');
const appointmentRoutes = require('./routes/appointments');
const requestRoutes = require('./routes/requests');

const app = express();
const server = http.createServer(app);

const allowedOrigins = [
  process.env.CLIENT_URL,
  'https://meetsync-sand.vercel.app',
  'http://localhost:5173',
  'http://localhost:5000',
].filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, curl, etc.) or matching allowed origins
    if (!origin || allowedOrigins.includes(origin) || origin.endsWith('.vercel.app')) {
      return callback(null, true);
    }
    return callback(null, true);
  },
  credentials: true,
};

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => callback(null, true),
    methods: ["GET", "POST"],
    credentials: true
  },
  transports: ['polling', 'websocket'],
  pingTimeout: 60000,
  pingInterval: 25000,
});

app.set('io', io);

io.use((socket, next) => {
  try {
    const decoded = jwt.verify(socket.handshake.auth.token, process.env.JWT_SECRET);
    const userId = decoded.userId || decoded.id;
    if (!mongoose.isObjectIdOrHexString(userId)) return next(new Error('Unauthorized'));
    socket.data.userId = userId;
    next();
  } catch {
    next(new Error('Unauthorized'));
  }
});

io.on('connection', (socket) => registerPresence(io, socket));

app.use(cors(corsOptions));
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/conversations', conversationRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/requests', requestRoutes);

app.get(['/', '/health', '/api/health'], (req, res) => {
  res.status(200).json({ status: 'ok', message: 'Meetsync API is running' });
});

app.use((req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

app.use((err, req, res, next) => {
  console.error('Server error:', err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ message: err.message || 'Internal Server Error' });
});



mongoose
  .connect(process.env.MONGO_URI)
  .then(async () => {
    await Promise.all([Message.init(), Conversation.init(), Request.init()]);
    console.log('✅ MongoDB Connected');
    startReminderJob();
    const PORT = process.env.PORT || 5000;
    server.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('❌ Database connection failed:', err.message);
    if (err.message && err.message.includes('ENOTFOUND')) {
      console.error('👉 Cause: MongoDB Atlas cluster host not found. Your MongoDB Atlas free cluster was likely PAUSED due to inactivity. Log in to cloud.mongodb.com and click Resume Cluster.');
    }
    process.exit(1);
  });
