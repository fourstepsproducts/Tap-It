const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const User = require('../models/User');
const Profile = require('../models/Profile');
const { verifyPassword, hashPassword } = require('../utils/password');
const { serializeDoc } = require('../utils/serializer');

// Generate JWT token
const generateToken = (userId, email, tokenVersion = 0) => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret === 'your_secret_key' || secret.trim() === '') {
    throw new Error('JWT_SECRET is not configured properly in environment.');
  }
  return jwt.sign({ id: userId, email, tokenVersion }, secret, { expiresIn: '30d' });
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

    const token = generateToken(user._id, user.email, user.tokenVersion || 0);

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

    const token = generateToken(user._id, user.email, user.tokenVersion || 0);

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
 * @desc    Logout (client deletes token; server returns success)
 */
const logout = async (req, res) => {
  return res.status(200).json({
    success: true,
    message: 'Logged out successfully.',
  });
};

const challengeDuration = 5 * 60 * 1000;
const resendCooldown = 60 * 1000;
const resetTokenDuration = 10 * 60 * 1000;
const maxAttempts = 5;

function recoveryConfig() {
  const { EMAIL_USER: user, EMAIL_PASS: pass, RECOVERY_OTP_SECRET: secret } = process.env;
  return user && pass && secret && Buffer.byteLength(secret) >= 32 ? { user, pass, secret } : null;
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
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: config.user,
        pass: config.pass,
      },
    });
    await transporter.sendMail({
      from: config.user,
      to: email,
      subject: 'Tap-It password recovery',
      text: 'Your Tap-It password recovery code is ' + code + '. It expires in 5 minutes.',
    });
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

  const existingUser = await User.findOne({ email }).select('_id').lean();
  if (!existingUser) {
    return res.status(404).json({
      success: false,
      message: 'This email is not registered. Please create an account.',
    });
  }

  const code = crypto.randomInt(1000000).toString().padStart(6, '0');
  const nonce = crypto.randomBytes(16).toString('hex');
  const now = new Date();
  // Enforce 60s resend cooldown; resending replaces and invalidates any previous OTP.
  const result = await User.updateOne({
    email,
    $or: [
      { recovery: { $exists: false } },
      { 'recovery.resendAvailableAt': { $lte: now } },
      { 'recovery.expiresAt': { $lte: now } },
    ],
  }, {
    $set: {
      recovery: {
        nonce,
        digest: otpDigest(config.secret, email, nonce, code),
        expiresAt: new Date(now.getTime() + challengeDuration),
        resendAvailableAt: new Date(now.getTime() + resendCooldown),
        attempts: 0,
      },
    },
  });
  if (!result.modifiedCount) {
    return res.status(429).json({
      success: false,
      message: 'Please wait 60 seconds before requesting another OTP.',
    });
  }

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: config.user,
        pass: config.pass,
      },
    });
    await transporter.sendMail({
      from: config.user,
      to: email,
      subject: 'Tap-It password recovery',
      text: 'Your Tap-It password recovery code is ' + code + '. It expires in 5 minutes.',
    });
    return res.status(200).json({ success: true, message: 'OTP sent to your email.' });
  } catch {
    console.error('Recovery email delivery failed. Check server mail configuration.');
    await User.updateOne({ email, 'recovery.nonce': nonce }, {
      $set: { 'recovery.attempts': maxAttempts, 'recovery.expiresAt': new Date(Date.now() + 60000) },
    });
    return res.status(502).json({
      success: false,
      message: 'Failed to send OTP email. Please try again.',
    });
  }
};

const verifyOtp = async (req, res) => {
  const config = recoveryConfig();
  if (!config) return res.status(503).json({ success: false, message: 'Password recovery is not configured.' });
  const email = recoveryEmail(req.body?.email);
  const { code } = req.body || {};
  if (!email || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ success: false, message: 'Enter a valid email and six-digit code.' });
  }
  const invalid = () => res.status(400).json({ success: false, message: 'Invalid or expired code. Codes expire after 5 minutes or five attempts.' });
  const now = new Date();
  const user = await User.findOneAndUpdate({
    email,
    'recovery.digest': { $exists: true },
    'recovery.expiresAt': { $gt: now },
    'recovery.attempts': { $lt: maxAttempts },
  }, { $inc: { 'recovery.attempts': 1 } }).select('+recovery');
  if (!user || !user.recovery?.digest) return invalid();
  const { nonce, digest } = user.recovery;
  const supplied = otpDigest(config.secret, email, nonce, code);
  if (!crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(digest, 'hex'))) return invalid();

  const resetToken = crypto.randomBytes(32).toString('hex');
  const resetDigest = otpDigest(config.secret, email, nonce, resetToken);
  const updated = await User.updateOne({
    _id: user._id,
    email,
    'recovery.nonce': nonce,
    'recovery.digest': digest,
  }, {
    $set: {
      'recovery.resetDigest': resetDigest,
      'recovery.resetExpiresAt': new Date(Date.now() + resetTokenDuration),
    },
    $unset: { 'recovery.digest': 1 },
  });
  if (!updated.modifiedCount) return invalid();
  return res.json({ success: true, resetToken });
};

const resetPassword = async (req, res) => {
  const config = recoveryConfig();
  if (!config) return res.status(503).json({ success: false, message: 'Password recovery is not configured.' });
  const email = recoveryEmail(req.body?.email);
  const { resetToken, password } = req.body || {};
  if (!email || typeof resetToken !== 'string' || !/^[0-9a-f]{64}$/.test(resetToken) ||
      typeof password !== 'string' || password.length < 8 || password.length > 1024) {
    return res.status(400).json({ success: false, message: 'Valid reset token and a password of 8 to 1024 characters are required.' });
  }
  const invalid = () => res.status(400).json({ success: false, message: 'Invalid or expired reset session. Please request a new OTP.' });
  const now = new Date();
  const user = await User.findOne({
    email,
    'recovery.resetDigest': { $exists: true },
    'recovery.resetExpiresAt': { $gt: now },
  }).select('+recovery');
  if (!user || !user.recovery?.resetDigest) return invalid();
  const { nonce, resetDigest } = user.recovery;
  const supplied = otpDigest(config.secret, email, nonce, resetToken);
  if (!crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(resetDigest, 'hex'))) return invalid();
  const hashed = await hashPassword(password);
  const result = await User.updateOne({
    _id: user._id,
    email,
    'recovery.nonce': nonce,
    'recovery.resetDigest': resetDigest,
    'recovery.resetExpiresAt': { $gt: now },
  }, {
    $set: { password: hashed, hash: 'argon2' },
    $inc: { tokenVersion: 1 },
    $unset: { recovery: 1, hashOptions: 1 },
  });
  if (!result.modifiedCount) return invalid();
  return res.json({ success: true, message: 'Password updated successfully.' });
};

module.exports = {
  requestRecovery,
  verifyOtp,
  resetPassword,
  register,
  login,
  getMe,
  logout,
  generateToken,
};
