const { generateId } = require('./idGenerator');

/**
 * Extract a client-supplied document identifier / idempotency key from request.
 */
function resolveClientId(req) {
  const raw =
    req.body?.$id ??
    req.body?.id ??
    req.body?.idempotencyKey ??
    req.get('idempotency-key');
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

/**
 * Look up an existing document by _id and enforce authenticated user ownership.
 * Returns { status: 'not_found' } | { status: 'replay', doc } | { status: 'conflict' }.
 */
async function checkExistingOwnership(Model, id, userId, ownerField = 'userId') {
  if (!id) return { status: 'not_found' };
  const existing = await Model.findOne({ _id: id });
  if (!existing) return { status: 'not_found' };
  if (String(existing[ownerField]) !== String(userId)) {
    return { status: 'conflict' };
  }
  return { status: 'replay', doc: existing };
}

/**
 * Persist a document with race-safe E11000 duplicate-key idempotency handling.
 * Returns { created: true, doc } | { created: false, replay: true, doc } | { created: false, conflict: true }.
 */
async function saveIdempotent(Model, doc, userId, ownerField = 'userId') {
  try {
    await doc.save();
    return { created: true, doc };
  } catch (error) {
    if (error && error.code === 11000) {
      const check = await checkExistingOwnership(Model, doc._id, userId, ownerField);
      if (check.status === 'replay') {
        return { created: false, replay: true, doc: check.doc };
      }
      if (check.status === 'conflict') {
        return { created: false, conflict: true };
      }
    }
    throw error;
  }
}

module.exports = {
  resolveClientId,
  checkExistingOwnership,
  saveIdempotent,
  generateId,
};
