const jwt = require('jsonwebtoken');
const User = require('../models/User');

/**
 * Authentication middleware.
 * Strictly verifies JWT tokens against JWT_SECRET.
 * Rejects requests if JWT_SECRET is missing or insecure placeholder.
 */
const authMiddleware = async (req, res, next) => {
  const secret = process.env.JWT_SECRET;

  if (!secret || secret === 'your_secret_key' || secret.trim() === '') {
    console.error('CRITICAL: JWT_SECRET is not properly configured.');
    return res.status(500).json({
      success: false,
      message: 'Server configuration error: Authentication secret not set.',
    });
  }

  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. No authentication token provided.',
    });
  }

  const token = authHeader.split(' ')[1];

  try {
    const decoded = jwt.verify(token, secret);
    const userId = decoded.id || decoded._id;
    const user = await User.findById(userId).select('tokenVersion').lean();
    if (!user || (user.tokenVersion || 0) !== (decoded.tokenVersion || 0)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired token.',
      });
    }
    req.user = {
      _id: userId,
      id: userId,
      email: decoded.email
    };
    return next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired token.',
    });
  }
};

module.exports = authMiddleware;
module.exports.protect = authMiddleware;
module.exports.authMiddleware = authMiddleware;
