const crypto = require('crypto');

/**
 * Generate a 20-character hexadecimal string matching Appwrite standard document IDs.
 */
function generateId() {
  return crypto.randomBytes(10).toString('hex');
}

module.exports = {
  generateId,
};
