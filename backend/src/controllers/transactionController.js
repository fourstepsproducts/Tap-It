const Item = require('../models/Item');
const Category = require('../models/Category');
const { page, dateRange } = require('./collectionFilters');
const Transaction = require('../models/Transaction');
const { serializeDoc, serializeDocs } = require('../utils/serializer');
const {
  resolveClientId,
  checkExistingOwnership,
  saveIdempotent,
  generateId,
} = require('../utils/idempotency');

// @desc    Get user transactions with optional filters (month, year, limit)
// @route   GET /api/transactions
// @access  Private
exports.getTransactions = async (req, res) => {
  try {
    const userId = req.user._id;
    const { month, year, isExpense, limit } = req.query;

    const query = { userId };

    if (month !== undefined && year !== undefined) {
      const m = parseInt(month, 10);
      const y = parseInt(year, 10);
      const start = new Date(Date.UTC(y, m - 1, 1));
      const end = new Date(Date.UTC(y, m, 1));
      query.dateTime = { $gte: start, $lt: end };
    } else if (year !== undefined) {
      const y = parseInt(year, 10);
      const start = new Date(Date.UTC(y, 0, 1));
      const end = new Date(Date.UTC(y + 1, 0, 1));
      query.dateTime = { $gte: start, $lt: end };
    }

    if (isExpense !== undefined) {
      query.isExpense = isExpense === 'true';
    }

    const transactions = await page(Transaction, query, 'dateTime', req.query);
    res.json(serializeDocs(transactions));
  } catch (error) {
    console.error('getTransactions error:', error);
    res.status(500).json({ message: 'Error retrieving transactions', error: error.message });
  }
};

// @desc    Create a new transaction
// @route   POST /api/transactions
// @access  Private
exports.createTransaction = async (req, res) => {
  try {
    const userId = req.user._id;
    const {
      title,
      name,
      amount,
      type,
      isExpense,
      categoryId,
      itemId,
      ledgerId,
      paymentMethod,
      dateTime,
      date
    } = req.body;

    const txTitle = title || name || 'Transaction';
    if (amount === undefined) {
      return res.status(400).json({ message: 'amount is required' });
    }

    const clientId = resolveClientId(req);
    const preCheck = await checkExistingOwnership(Transaction, clientId, userId);
    if (preCheck.status === 'conflict') {
      return res.status(409).json({ message: 'Transaction identifier conflict' });
    }
    if (preCheck.status === 'replay') {
      return res.status(200).json(serializeDoc(preCheck.doc));
    }

    const txIsExpense = isExpense !== undefined ? isExpense : (type !== 'income');
    const txDate = dateTime ? new Date(dateTime) : (date ? new Date(date) : new Date());

    const transaction = new Transaction({
      _id: clientId || generateId(),
      userId,
      title: txTitle,
      amount,
      isExpense: txIsExpense,
      dateTime: txDate,
      categoryId: categoryId || null,
      itemId: itemId || null,
      ledgerId: ledgerId || null,
      paymentMethod: paymentMethod || null
    });

    const saveResult = await saveIdempotent(Transaction, transaction, userId);
    if (saveResult.conflict) {
      return res.status(409).json({ message: 'Transaction identifier conflict' });
    }
    if (saveResult.replay) {
      return res.status(200).json(serializeDoc(saveResult.doc));
    }

    for (const [model, ref] of [[Category, transaction.categoryId], [Item, transaction.itemId]]) {
      if (ref) await model.updateOne({ _id: ref, userId }, { $inc: { usageCount: 1 } });
    }
    res.status(201).json(serializeDoc(transaction));
  } catch (error) {
    console.error('createTransaction error:', error);
    res.status(500).json({ message: 'Error creating transaction', error: error.message });
  }
};

// @desc    Delete a transaction
// @route   DELETE /api/transactions/:id
// @access  Private
exports.deleteTransaction = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;

    const tx = await Transaction.findOneAndDelete({ _id: id, userId });
    if (!tx) {
      return res.status(404).json({ message: 'Transaction not found or unauthorized' });
    }

    for (const [model, ref] of [[Category, tx.categoryId], [Item, tx.itemId]]) {
      if (ref) await model.updateOne({ _id: ref, userId, usageCount: { $gt: 0 } }, { $inc: { usageCount: -1 } });
    }
    res.json({ message: 'Transaction deleted successfully', id });
  } catch (error) {
    console.error('deleteTransaction error:', error);
    res.status(500).json({ message: 'Error deleting transaction', error: error.message });
  }
};

// @desc    Delete all transactions for user (reset)
// @route   DELETE /api/transactions
// @access  Private
exports.deleteAllTransactions = async (req, res) => {
  try {
    const userId = req.user._id;
    const result = await Transaction.deleteMany({ userId, ...dateRange(req.query, 'dateTime') });
    const filter = { userId, ...dateRange(req.query, 'createdAt') };
    await Item.deleteMany(filter);
    await Category.deleteMany(filter);
    res.json({ message: 'All transactions deleted', count: result.deletedCount });
  } catch (error) {
    console.error('deleteAllTransactions error:', error);
    res.status(500).json({ message: 'Error resetting transactions', error: error.message });
  }
};
