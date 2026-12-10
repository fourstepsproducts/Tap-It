const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const path = require('path');
const dotenv = require('dotenv');

// Load environment variables from backend/.env regardless of CWD
dotenv.config({ path: path.join(__dirname, '../.env') });

const connectDB = require('./config/db');
const { profilesDir } = require('./config/storage');

// Route handlers
const authRoutes = require('./routes/authRoutes');
const profileRoutes = require('./routes/profileRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const itemRoutes = require('./routes/itemRoutes');
const transactionRoutes = require('./routes/transactionRoutes');
const ledgerRoutes = require('./routes/ledgerRoutes');
const investmentRoutes = require('./routes/investmentRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const dutchRoutes = require('./routes/dutchRoutes');
const goalRoutes = require('./routes/goalRoutes');
const uploadRoutes = require('./routes/uploadRoutes');

const app = express();

// Middlewares
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Strictly expose only the profiles directory
app.use('/uploads/profiles', express.static(profilesDir));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/profiles', profileRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/items', itemRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/ledger', ledgerRoutes);
app.use('/api/investments', investmentRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/dutch', dutchRoutes);
app.use('/api/goals', goalRoutes);
app.use('/api/upload', uploadRoutes);

// Health check endpoint
app.get('/api/health', (req, res) => {
  const dbStatus = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  };

  const connectionState = mongoose.connection.readyState;

  res.status(200).json({
    status: 'ok',
    message: 'Tap-It Backend Service is running',
    timestamp: new Date().toISOString(),
    database: {
      status: dbStatus[connectionState] || 'unknown',
      readyState: connectionState,
    },
  });
});

const PORT = process.env.PORT || 5010;

/**
 * Async server initialization:
 * Ensures MongoDB connects successfully BEFORE listening for HTTP requests.
 */
const startServer = async () => {
  try {
    // 1. Await database connection first
    await connectDB();

    // 2. Start accepting incoming traffic only after DB is ready
    const server = app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });

    return server;
  } catch (err) {
    console.error(`FATAL: Server startup aborted due to error: ${err.message}`);
    process.exit(1);
  }
};

// Start server if executed directly
if (require.main === module) {
  startServer();
}

module.exports = { app, startServer };
