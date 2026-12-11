const crypto = require('crypto');
const RevokedSession = require('../models/RevokedSession');
const jwt = require('jsonwebtoken');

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
    if (typeof (decoded.id || decoded._id) !== 'string' || !(decoded.id || decoded._id).trim()) {
      return res.status(401).json({ message: 'Invalid session identity' });
    }
    req.sessionDigest = crypto.createHash('sha256').update(token).digest('hex');
    req.sessionExpiry = new Date(decoded.exp * 1000);
    if (!Number.isFinite(req.sessionExpiry.getTime())) {
      return res.status(401).json({ message: 'Invalid session expiry' });
    }
    try {
      if (await RevokedSession.exists({ _id: req.sessionDigest })) {
        return res.status(401).json({ message: 'Session has ended' });
      }
    } catch {
      return res.status(503).json({ message: 'Session validation unavailable' });
    }
    req.user = {
      _id: decoded.id || decoded._id,
      id: decoded.id || decoded._id,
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
