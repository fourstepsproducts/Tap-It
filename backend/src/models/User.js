const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true }, // Appwrite user ID ($id / _uid)
    name: { type: String, default: '' },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, default: '' },
    photoUrl: { type: String, default: null },
    status: { type: Boolean, default: true },
    password: { type: String, required: true, select: false }, // Preserves original Argon2id or encrypted envelope
    hash: { type: String, default: 'argon2', select: false }, // Matches original Appwrite column name
    hashOptions: { type: mongoose.Schema.Types.Mixed, default: null, select: false },
    recovery: {
      type: new mongoose.Schema({ nonce: String, digest: String, expiresAt: Date, attempts: Number }, { _id: false }),
      select: false,
    },
    emailVerification: { type: Boolean, default: false },
    phoneVerification: { type: Boolean, default: false },
    tokenVersion: { type: Number, default: 0 },
    recovery: { type: mongoose.Schema.Types.Mixed, default: undefined, select: false },
  },
  {
    timestamps: true,
    _id: false, // Prevents auto-generating ObjectId; custom string _id is primary key
    toJSON: {
      transform: (doc, ret) => {
        delete ret.password;
        delete ret.recovery;
        delete ret.hash;
        delete ret.hashOptions;
        return ret;
      },
    },
    toObject: {
      transform: (doc, ret) => {
        delete ret.password;
        delete ret.recovery;
        delete ret.hash;
        delete ret.hashOptions;
        return ret;
      },
    },
  }
);

// Note: email already has unique: true in path definition above, avoiding duplicate index warnings.

module.exports = mongoose.models.User || mongoose.model('User', UserSchema);
