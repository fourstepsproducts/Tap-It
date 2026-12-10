// The cursor must be looked up inside the same ownership/filter scope as the page.
async function page(model, filter, field, { lastId, limit }) {
  if (lastId) {
    const cursor = await model.findOne({ ...filter, _id: lastId }).lean();
    if (!cursor) return [];
    filter = { $and: [filter, { $or: [
      { [field]: { $lt: cursor[field] } },
      { [field]: cursor[field], _id: { $lt: cursor._id } },
    ] }] };
  }
  const query = model.find(filter).sort({ [field]: -1, _id: -1 });
  if (limit !== undefined) {
    const size = Number(limit);
    if (!Number.isSafeInteger(size) || size <= 0) return [];
    query.limit(size);
  }
  return query.lean();
}

function dateRange({ startDate, endDate }, field) {
  const bounds = {};
  if (startDate !== undefined) bounds.$gte = new Date(startDate);
  if (endDate !== undefined) bounds.$lte = new Date(endDate);
  if (Object.values(bounds).some(date => Number.isNaN(date.getTime()))) {
    throw new Error('Invalid date range');
  }
  return Object.keys(bounds).length ? { [field]: bounds } : {};
}

module.exports = { page, dateRange };
