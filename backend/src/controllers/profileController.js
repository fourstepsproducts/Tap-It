const crypto = require('crypto');
const Profile = require('../models/Profile');
const User = require('../models/User');
const { serializeDoc, serializeList } = require('../utils/serializer');

const generateId = () => crypto.randomBytes(10).toString('hex');

// GET /api/profiles/me
const getMyProfile = async (req, res) => {
  try {
    let profile = await Profile.findOne({ userId: req.user.id });
    if (!profile) {
      profile = await Profile.create({
        _id: generateId(),
        userId: req.user.id,
        name: req.user.name || '',
        email: req.user.email || '',
        phone: '',
        banks: [],
        primaryPaymentMethods: {},
        customPaymentMethods: [],
        photoUrl: null,
      });
    }
    return res.status(200).json(serializeDoc(profile));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/profiles/me
const updateMyProfile = async (req, res) => {
  try {
    const update = { ...req.body };
    delete update._id;
    delete update.$id;
    delete update.userId;

    const profile = await Profile.findOneAndUpdate(
      { userId: req.user.id },
      { $set: update, $setOnInsert: { _id: generateId() } },
      { returnDocument: 'after', upsert: true }
    );
    return res.status(200).json(serializeDoc(profile));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/profiles/search?query=xxx (Public to auth users for ledger contact lookup)
const searchProfiles = async (req, res) => {
  try {
    const query = req.query.query || req.query.q || '';
    if (!query.trim()) {
      return res.status(200).json({ total: 0, documents: [] });
    }
    const regex = new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const profiles = await Profile.find({
      $or: [{ name: regex }, { phone: regex }, { email: regex }],
    }).select('userId name email phone photoUrl').limit(20);
    return res.status(200).json(serializeList(profiles));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/profiles/by-ids (Fetch profiles by list of user IDs)
const getProfilesByIds = async (req, res) => {
  try {
    const userIds = req.body.userIds || [];
    const profiles = await Profile.find({ userId: { $in: userIds } }).select('userId name email phone photoUrl');
    return res.status(200).json(serializeList(profiles));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

async function getByPhone(req, res) {
  try {
    const phone = String(req.query.phone || '').trim();
    const digits = phone.replace(/\D/g, '');
    if (!digits) return res.json(null);
    const profile = await Profile.findOne({ phone: { $in: [phone, digits, '+' + digits] } }).select('userId name email phone photoUrl');
    res.json(serializeDoc(profile));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
}

module.exports = {
  getByPhone,
  getMyProfile,
  updateMyProfile,
  searchProfiles,
  getProfilesByIds,
};

