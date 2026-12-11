const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const RevokedSession = require('../models/RevokedSession');
const User = require('../models/User');
const Profile = require('../models/Profile');
const { verifyPassword, hashPassword } = require('../utils/password');
const { serializeDoc } = require('../utils/serializer');

// Generate JWT token
const generateToken = (userId, email) => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret === 'your_secret_key' || secret.trim() === '') {
    throw new Error('JWT_SECRET is not configured properly in environment.');
  }
  return jwt.sign({ id: userId, email }, secret, { expiresIn: '30d', jwtid: crypto.randomUUID() });
};

// Generate 20-character hexadecimal string matching Appwrite IDs
const generateAppwriteId = () => {
  return crypto.randomBytes(10).toString('hex');
};

/**
 * @route   POST /api/auth/register
 * @desc    Register a new user account & initialize default profile
 */
const register = async (req, res) => {
  try {
    const { email, password, name, phone } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required.' });
    }

    const trimmedEmail = email.trim().toLowerCase();

    // Check existing user
    const existing = await User.findOne({ email: trimmedEmail });
    if (existing) {
      return res.status(409).json({ success: false, message: 'User with this email already exists.' });
    }

    // Securely hash password with Argon2id
    const hashedPassword = await hashPassword(password);
    const userId = generateAppwriteId();

    const user = await User.create({
      _id: userId,
      name: name ? name.trim() : '',
      email: trimmedEmail,
      phone: phone ? phone.trim() : '',
      password: hashedPassword,
      hash: 'argon2',
      status: true,
    });

    // Automatically create matching profile document
    await Profile.create({
      _id: generateAppwriteId(),
      userId,
      name: user.name,
      email: user.email,
      phone: user.phone,
      banks: [],
      primaryPaymentMethods: {},
      customPaymentMethods: [],
      photoUrl: null,
    });

    const token = generateToken(user._id, user.email);

    return res.status(201).json({
      success: true,
      message: 'Account registered successfully.',
      token,
      user: serializeDoc(user),
    });
  } catch (err) {
    console.error('Registration error:', err.message);
    return res.status(500).json({ success: false, message: 'Registration failed.', error: err.message });
  }
};

/**
 * @route   POST /api/auth/login
 * @desc    Authenticate with email and password
 */
const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Email and password are required.' });
    }

    const trimmedEmail = email.trim().toLowerCase();

    // Query user including password field (select: false)
    const user = await User.findOne({ email: trimmedEmail }).select('+password +hash +hashOptions');
    if (!user) {
      return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    }

    const isValid = await verifyPassword(user.password, password);
    if (!isValid) {
      return res.status(401).json({ success: false, message: 'Invalid email or password.' });
    }

    // Transparent password upgrade: if user logged in with legacy encrypted envelope, upgrade to native Argon2id string
    if (user.password.startsWith('{')) {
      try {
        const freshHash = await hashPassword(password);
        await User.updateOne({ _id: user._id, password: user.password }, { $set: { password: freshHash } });
      } catch (upgradeErr) {
        console.warn('Password upgrade notice:', upgradeErr.message);
      }
    }

    const token = generateToken(user._id, user.email);

    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      token,
      user: serializeDoc(user),
    });
  } catch (err) {
    console.error('Login error:', err.message);
    return res.status(500).json({ success: false, message: 'Login failed.', error: err.message });
  }
};

/**
 * @route   GET /api/auth/me
 * @desc    Get currently authenticated user details and profile
 */
const getMe = async (req, res) => {
  try {
    const userId = req.user.id;
    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Fetch linked profile
    const profile = await Profile.findOne({ userId });

    return res.status(200).json({
      success: true,
      user: serializeDoc(user),
      profile: serializeDoc(profile),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: 'Failed to fetch user.', error: err.message });
  }
};

/**
 * @route   POST /api/auth/logout
 * @desc    Revoke this bearer token through its expiry
 */
const logout = async (req, res) => {
  try {
    await RevokedSession.updateOne({ _id: req.sessionDigest },
      { $set: { expiresAt: req.sessionExpiry } }, { upsert: true });
  } catch {
    return res.status(503).json({ message: 'Session revocation unavailable' });
  }
  return res.status(200).json({
    success: true,
    message: 'Logged out successfully.',
  });
};

const challengeDuration = 10 * 60 * 1000;
const maxAttempts = 5;

function recoveryConfig() {
  const { RESEND_API_KEY: key, RECOVERY_FROM_EMAIL: from, RECOVERY_OTP_SECRET: secret } = process.env;
  return key && from && secret && Buffer.byteLength(secret) >= 32 ? { key, from, secret } : null;
}

function recoveryEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function otpDigest(secret, email, nonce, code) {
  return crypto.createHmac('sha256', secret).update(JSON.stringify([email, nonce, code])).digest('hex');
}

async function deliverRecoveryCode(config, email, code, nonce) {
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: config.from, to: [email], subject: 'Tap-It password recovery',
        text: 'Your Tap-It password recovery code is ' + code + '. It expires in 10 minutes.',
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Mail provider rejected request');
  } catch {
    console.error('Recovery email delivery failed. Check server mail configuration.');
    // Allow another delivery after a short cooldown, without accepting an undelivered code.
    await User.updateOne({ email, 'recovery.nonce': nonce }, {
      $set: { 'recovery.attempts': maxAttempts, 'recovery.expiresAt': new Date(Date.now() + 60000) },
    });
  }
}

const requestRecovery = async (req, res) => {
  const config = recoveryConfig();
  if (!config) return res.status(503).json({ success: false, message: 'Password recovery is not configured.' });
  const email = recoveryEmail(req.body?.email);
  if (!email) return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
  const code = crypto.randomInt(1000000).toString().padStart(6, '0');
  const nonce = crypto.randomBytes(16).toString('hex');
  // A resend cannot replace an active challenge or refresh its attempt budget.
  const result = await User.updateOne({
    email, $or: [{ recovery: { $exists: false } }, { 'recovery.expiresAt': { $lte: new Date() } }],
  }, { $set: { recovery: { nonce, digest: otpDigest(config.secret, email, nonce, code),
    expiresAt: new Date(Date.now() + challengeDuration), attempts: 0 } } });
  if (result.modifiedCount) {
    // Do not reveal account existence via response status or mail-provider latency.
    void deliverRecoveryCode(config, email, code, nonce).catch(() => console.error('Recovery cleanup failed.'));
  }
  return res.status(202).json({ success: true, message: 'If this account exists, check your email for the recovery code.' });
};

const resetPassword = async (req, res) => {
  const config = recoveryConfig();
  if (!config) return res.status(503).json({ success: false, message: 'Password recovery is not configured.' });
  const email = recoveryEmail(req.body?.email);
  const { code, password } = req.body || {};
  if (!email || typeof code !== 'string' || !/^\d{6}$/.test(code) ||
      typeof password !== 'string' || password.length < 8 || password.length > 1024) {
    return res.status(400).json({ success: false, message: 'Enter a six-digit code and a password of 8 to 1024 characters.' });
  }
  const invalid = () => res.status(400).json({ success: false, message: 'Invalid or expired code. Codes expire after 10 minutes or five attempts.' });
  // Reserve an attempt atomically so concurrent submissions cannot evade the cap.
  const user = await User.findOneAndUpdate({
    email, 'recovery.expiresAt': { $gt: new Date() }, 'recovery.attempts': { $lt: maxAttempts },
  }, { $inc: { 'recovery.attempts': 1 } }).select('+recovery');
  if (!user) return invalid();
  const { nonce, digest } = user.recovery;
  const supplied = otpDigest(config.secret, email, nonce, code);
  if (!crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(digest, 'hex'))) return invalid();
  const hashed = await hashPassword(password);
  const result = await User.updateOne({
    _id: user._id, email, 'recovery.nonce': nonce, 'recovery.expiresAt': { $gt: new Date() },
  }, { $set: { password: hashed, hash: 'argon2' }, $unset: { recovery: 1, hashOptions: 1 } });
  if (!result.modifiedCount) return invalid();
  return res.json({ success: true });
};

module.exports = {
  requestRecovery,
  resetPassword,
  register,
  login,
  getMe,
  logout,
  generateToken,
};
