const crypto = require('crypto');
const jwt = require('jsonwebtoken');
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
  return jwt.sign({ id: userId, email }, secret, { expiresIn: '30d' });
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
        user.password = freshHash;
        await user.save();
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
 * @desc    Logout (client deletes token; server returns success)
 */
const logout = async (req, res) => {
  return res.status(200).json({
    success: true,
    message: 'Logged out successfully.',
  });
};

module.exports = {
  register,
  login,
  getMe,
  logout,
  generateToken,
};
