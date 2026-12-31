const crypto = require('crypto');
const Item = require('../models/Item');
const { serializeDoc, serializeList } = require('../utils/serializer');

const generateId = () => crypto.randomBytes(10).toString('hex');

// GET /api/items
const getItems = async (req, res) => {
  try {
    const filter = { userId: req.user.id };
    if (req.query.categoryId) {
      filter.categoryId = req.query.categoryId;
    }
    const items = await Item.find(filter).sort(req.query.quick === 'true' ? { createdAt: -1 } : { usageCount: -1 }).limit(req.query.quick === 'true' ? 100 : 0);
    return res.status(200).json(serializeList(items));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/items
const createItem = async (req, res) => {
  try {
    const { title, categoryId, amount, isExpense, frequency, icon, dueDay, reminderEnabled, isVariable, entryMode, order } = req.body;
    if (!title || !categoryId) {
      return res.status(400).json({ success: false, message: 'Item title and categoryId are required.' });
    }
    const resolvedEntryMode = entryMode === 'enter_amount' ? 'enter_amount' : 'one_tap';
    const item = await Item.create({
      _id: req.body.$id || req.body.id || generateId(),
      userId: req.user.id,
      categoryId,
      title: title.trim(),
      amount: resolvedEntryMode === 'enter_amount' ? (Number(amount) || 0) : (Number(amount) || 0),
      isExpense: isExpense !== undefined ? isExpense : true,
      frequency: frequency || 'daily',
      icon: icon || null,
      dueDay: dueDay !== undefined ? dueDay : null,
      reminderEnabled: !!reminderEnabled,
      isVariable: !!isVariable,
      entryMode: resolvedEntryMode,
      order: Number(order) || 9999,
      usageCount: 0,
    });
    return res.status(201).json(serializeDoc(item));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/items/:id
const updateItem = async (req, res) => {
  try {
    const item = await Item.findOne({ _id: req.params.id, userId: req.user.id });
    if (!item) {
      return res.status(404).json({ success: false, message: 'Item not found.' });
    }
    const fields = ['title', 'categoryId', 'amount', 'isExpense', 'frequency', 'icon', 'dueDay', 'reminderEnabled', 'isVariable', 'entryMode', 'order', 'usageCount'];
    for (const f of fields) {
      if (req.body[f] !== undefined) {
        item[f] = req.body[f];
      }
    }
    await item.save();
    return res.status(200).json(serializeDoc(item));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// DELETE /api/items/:id
const deleteItem = async (req, res) => {
  try {
    const item = await Item.findOneAndDelete({ _id: req.params.id, userId: req.user.id });
    if (!item) {
      return res.status(404).json({ success: false, message: 'Item not found.' });
    }
    return res.status(200).json({ success: true, message: 'Item deleted successfully.' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/items/:id/increment-usage
const incrementItemUsage = async (req, res) => {
  try {
    const item = await Item.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { $inc: { usageCount: 1 } },
      { new: true }
    );
    if (!item) {
      return res.status(404).json({ success: false, message: 'Item not found.' });
    }
    return res.status(200).json(serializeDoc(item));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = {
  getItems,
  createItem,
  updateItem,
  deleteItem,
  incrementItemUsage,
};

