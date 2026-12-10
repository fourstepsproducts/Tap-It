const crypto = require('crypto');
const Category = require('../models/Category');
const Item = require('../models/Item');
const { serializeDoc, serializeList } = require('../utils/serializer');

const generateId = () => crypto.randomBytes(10).toString('hex');

// GET /api/categories
const getCategories = async (req, res) => {
  try {
    const filter = { userId: req.user.id };
    if (req.query.type) {
      filter.type = req.query.type;
    }
    const categories = await Category.find(filter).sort({ usageCount: -1, name: 1 });
    return res.status(200).json(serializeList(categories));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/categories
const createCategory = async (req, res) => {
  try {
    const { name, icon, type, budgetLimit } = req.body;
    if (!name) {
      return res.status(400).json({ success: false, message: 'Category name is required.' });
    }
    const category = await Category.create({
      _id: req.body.$id || req.body.id || generateId(),
      userId: req.user.id,
      name: name.trim(),
      icon: icon || 'category',
      type: type || 'expense',
      budgetLimit: Number(budgetLimit) || 0,
      usageCount: 0,
    });
    return res.status(201).json(serializeDoc(category));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/categories/:id
const updateCategory = async (req, res) => {
  try {
    const category = await Category.findOne({ _id: req.params.id, userId: req.user.id });
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found.' });
    }
    const { name, icon, type, budgetLimit, usageCount } = req.body;
    if (name !== undefined) category.name = name.trim();
    if (icon !== undefined) category.icon = icon;
    if (type !== undefined) category.type = type;
    if (budgetLimit !== undefined) category.budgetLimit = Number(budgetLimit);
    if (usageCount !== undefined) category.usageCount = Number(usageCount);

    await category.save();
    return res.status(200).json(serializeDoc(category));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// DELETE /api/categories/:id
const deleteCategory = async (req, res) => {
  try {
    const category = await Category.findOneAndDelete({ _id: req.params.id, userId: req.user.id });
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found.' });
    }
    await require('../models/Item').deleteMany({ userId: req.user.id, categoryId: req.params.id });
    return res.status(200).json({ success: true, message: 'Category deleted successfully.' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/categories/:id/increment-usage
const incrementCategoryUsage = async (req, res) => {
  try {
    const category = await Category.findOneAndUpdate(
      { _id: req.params.id, userId: req.user.id },
      { $inc: { usageCount: 1 } },
      { new: true }
    );
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found.' });
    }
    return res.status(200).json(serializeDoc(category));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

module.exports = {
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  incrementCategoryUsage,
};

