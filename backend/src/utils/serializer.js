/**
 * Helper to ensure consistent Appwrite response shape.
 * Wraps document or list of documents with $id, $createdAt, $updatedAt.
 */
function serializeDoc(doc) {
  if (!doc) return null;
  const obj = doc.toObject ? doc.toObject() : { ...doc };

  obj.id = String(obj._id || obj.id || '');
  obj.$id = obj.id;

  if (obj.createdAt) {
    obj.$createdAt = new Date(obj.createdAt).toISOString();
  }
  if (obj.updatedAt) {
    obj.$updatedAt = new Date(obj.updatedAt).toISOString();
  }

  return obj;
}

function serializeList(docs) {
  const serialized = (docs || []).map(serializeDoc);
  return {
    total: serialized.length,
    documents: serialized,
  };
}

function serializeDocs(docs) {
  return (docs || []).map(serializeDoc);
}

module.exports = {
  serializeDoc,
  serializeDocs,
  serializeList,
};

