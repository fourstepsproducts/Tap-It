const crypto = require('crypto');
const argon2 = require('argon2');

/**
 * Decrypts an Appwrite encrypted password envelope using the Appwrite OpenSSL key.
 * Appwrite uses openssl_encrypt($data, 'AES-128-GCM', $key, 0, $iv, $tag).
 * The key is 32 bytes (or 16 bytes depending on algorithm version).
 * If the key is not configured in process.env.APPWRITE_OPENSSL_KEY, decryption cannot be completed.
 */
function decryptAppwritePassword(envelopeJson, secretKey) {
  if (!secretKey) {
    throw new Error('APPWRITE_OPENSSL_KEY is not configured in environment.');
  }

  const envelope = typeof envelopeJson === 'string' ? JSON.parse(envelopeJson) : envelopeJson;
  const { data, method, iv, tag } = envelope;

  if (!data || !iv || !tag) {
    throw new Error('Invalid Appwrite password envelope structure.');
  }

  // Determine key buffer (Appwrite key is either raw string or hex/base64)
  let keyBuf = Buffer.from(secretKey, 'utf-8');
  if (keyBuf.length > 16 && method.toLowerCase() === 'aes-128-gcm') {
    // For 128-bit GCM, standard key size is 16 bytes. Appwrite OpenSSL uses the first 16 bytes.
    keyBuf = keyBuf.subarray(0, 16);
  }

  // Appwrite OpenSSL serialization uses:
  // - iv: 24-character hexadecimal string (12 bytes) or fallback to base64
  // - tag: 32-character hexadecimal string (16 bytes) or fallback to base64
  // - data: base64-encoded ciphertext
  const ivBuf = (typeof iv === 'string' && iv.length === 24 && /^[0-9a-fA-F]+$/.test(iv))
    ? Buffer.from(iv, 'hex')
    : Buffer.from(iv, 'base64');

  const tagBuf = (typeof tag === 'string' && tag.length === 32 && /^[0-9a-fA-F]+$/.test(tag))
    ? Buffer.from(tag, 'hex')
    : Buffer.from(tag, 'base64');

  const encryptedBuf = Buffer.from(data, 'base64');

  const decipher = crypto.createDecipheriv(method.toLowerCase(), keyBuf, ivBuf);
  decipher.setAuthTag(tagBuf);

  let decrypted = decipher.update(encryptedBuf, null, 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted; // Returns original Argon2 hash string
}

/**
 * Verifies a candidate plaintext password against a stored user password value.
 * Supports:
 *   1. Direct standard Argon2 hash strings ($argon2id$...)
 *   2. Encrypted Appwrite envelopes ({"data":"...","method":"aes-128-gcm",...})
 */
async function verifyPassword(storedPassword, candidatePassword) {
  if (!storedPassword || !candidatePassword) {
    return false;
  }

  // 1. Direct Argon2 hash string
  if (storedPassword.startsWith('$argon2id$') || storedPassword.startsWith('$argon2i$')) {
    return await argon2.verify(storedPassword, candidatePassword);
  }

  // 2. Encrypted envelope
  if (storedPassword.startsWith('{') && storedPassword.includes('"data"')) {
    const secretKey = process.env.APPWRITE_OPENSSL_KEY || process.env._APP_OPENSSL_KEY_V1;
    if (!secretKey) {
      console.warn('Authentication Warning: Cannot decrypt legacy Appwrite password because APPWRITE_OPENSSL_KEY is not configured.');
      return false;
    }

    try {
      const argonHash = decryptAppwritePassword(storedPassword, secretKey);
      return await argon2.verify(argonHash, candidatePassword);
    } catch (err) {
      console.error('Failed to verify legacy Appwrite encrypted password:', err.message);
      return false;
    }
  }

  // 3. Fallback for bcrypt if present
  return false;
}

/**
 * Hashes a plaintext password using standard Argon2id.
 */
async function hashPassword(plainPassword) {
  return await argon2.hash(plainPassword, {
    type: argon2.argon2id,
    memoryCost: 2048,
    timeCost: 4,
    parallelism: 3,
  });
}

module.exports = {
  verifyPassword,
  hashPassword,
  decryptAppwritePassword,
};
