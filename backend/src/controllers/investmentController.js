const { page, dateRange } = require('./collectionFilters');
const Investment = require('../models/Investment');
const InvestmentTransaction = require('../models/InvestmentTransaction');
const { serializeDoc, serializeDocs } = require('../utils/serializer');
const {
  resolveClientId,
  checkExistingOwnership,
  saveIdempotent,
  generateId,
} = require('../utils/idempotency');

// @desc    Get user investments
// @route   GET /api/investments
// @access  Private
exports.getInvestments = async (req, res) => {
  try {
    const userId = req.user._id;
    const { type } = req.query;

    const query = { userId };
    if (type) query.type = type;

    const investments = await page(Investment, query, 'investedAmount', req.query);
    res.json(serializeDocs(investments));
  } catch (error) {
    console.error('getInvestments error:', error);
    res.status(500).json({ message: 'Error retrieving investments', error: error.message });
  }
};

// @desc    Create an investment
// @route   POST /api/investments
// @access  Private
exports.createInvestment = async (req, res) => {
  try {
    const userId = req.user._id;
    const {
      name,
      title,
      amount,
      investedAmount,
      currentAmount,
      currentValue,
      type,
      quantity,
      lastUpdated
    } = req.body;

    const invName = name || title;
    const finalInvested = investedAmount !== undefined ? investedAmount : amount;
    const finalCurrent = currentAmount !== undefined ? currentAmount : (currentValue !== undefined ? currentValue : finalInvested);

    if (!invName || finalInvested === undefined) {
      return res.status(400).json({ message: 'name and invested amount are required' });
    }

    const clientId = resolveClientId(req);
    const preCheck = await checkExistingOwnership(Investment, clientId, userId);
    if (preCheck.status === 'conflict') {
      return res.status(409).json({ message: 'Investment identifier conflict' });
    }
    if (preCheck.status === 'replay') {
      return res.status(200).json(serializeDoc(preCheck.doc));
    }

    const investment = new Investment({
      _id: clientId || generateId(),
      userId,
      name: invName,
      type: type || 'Stocks',
      investedAmount: finalInvested,
      currentAmount: finalCurrent,
      quantity: quantity !== undefined ? quantity : 0,
      lastUpdated: lastUpdated ? new Date(lastUpdated) : new Date()
    });

    const saveResult = await saveIdempotent(Investment, investment, userId);
    if (saveResult.conflict) {
      return res.status(409).json({ message: 'Investment identifier conflict' });
    }
    if (saveResult.replay) {
      return res.status(200).json(serializeDoc(saveResult.doc));
    }
    res.status(201).json(serializeDoc(investment));
  } catch (error) {
    console.error('createInvestment error:', error);
    res.status(500).json({ message: 'Error creating investment', error: error.message });
  }
};

// @desc    Update an investment
// @route   PUT /api/investments/:id
// @access  Private
exports.updateInvestment = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;
    const updates = { ...req.body };

    delete updates._id;
    delete updates.$id;
    delete updates.userId;

    if (updates.currentValue !== undefined && updates.currentAmount === undefined) {
      updates.currentAmount = updates.currentValue;
    }
    if (updates.amount !== undefined && updates.investedAmount === undefined) {
      updates.investedAmount = updates.amount;
    }
    updates.lastUpdated = new Date();

    const investment = await Investment.findOneAndUpdate(
      { _id: id, userId },
      { $set: updates },
      { returnDocument: 'after' }
    );

    if (!investment) {
      return res.status(404).json({ message: 'Investment not found or unauthorized' });
    }

    res.json(serializeDoc(investment));
  } catch (error) {
    console.error('updateInvestment error:', error);
    res.status(500).json({ message: 'Error updating investment', error: error.message });
  }
};

// @desc    Delete all investments for authenticated user (reset)
// @route   DELETE /api/investments
// @access  Private
exports.deleteAllInvestments = async (req, res) => {
  try {
    const userId = req.user._id;
    const result = await Investment.deleteMany({ userId, ...dateRange(req.query, 'lastUpdated') });
    // Also delete associated investment transactions
    await InvestmentTransaction.deleteMany({ userId, ...dateRange(req.query, 'dateTime') });
    res.json({ message: 'All investments deleted', deletedCount: result.deletedCount });
  } catch (error) {
    console.error('deleteAllInvestments error:', error);
    res.status(500).json({ message: 'Error resetting investments', error: error.message });
  }
};

// @desc    Delete an investment
// @route   DELETE /api/investments/:id
// @access  Private
exports.deleteInvestment = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;

    const inv = await Investment.findOneAndDelete({ _id: id, userId });
    if (!inv) {
      return res.status(404).json({ message: 'Investment not found or unauthorized' });
    }

    // Also delete any child transactions for this investment
    await InvestmentTransaction.deleteMany({ investmentId: id, userId });

    res.json({ message: 'Investment deleted successfully', id });
  } catch (error) {
    console.error('deleteInvestment error:', error);
    res.status(500).json({ message: 'Error deleting investment', error: error.message });
  }
};

// ================= Investment Transactions =================

// @desc    Get user investment transactions with optional investmentId and cursor pagination (lastId, limit)
// @route   GET /api/investments/transactions
// @access  Private
exports.getInvestmentTransactions = async (req, res) => {
  try {
    const userId = req.user._id;
    const { investmentId, lastId, limit } = req.query;

    const query = { userId };
    if (investmentId) {
      query.investmentId = investmentId;
    }

    // Cursor pagination using lastId with deterministic tie-breaker (_id)
    if (lastId) {
      const lastDoc = await InvestmentTransaction.findOne({ _id: lastId, userId }).lean();
      if (lastDoc) {
        query.$or = [
          { dateTime: { $lt: lastDoc.dateTime } },
          { dateTime: lastDoc.dateTime, _id: { $lt: lastDoc._id } }
        ];
      }
    }

    const pageSize = limit ? parseInt(limit, 10) : 25;
    const transactions = await InvestmentTransaction.find(query)
      .sort({ dateTime: -1, _id: -1 })
      .limit(pageSize)
      .lean();

    res.json(serializeDocs(transactions));
  } catch (error) {
    console.error('getInvestmentTransactions error:', error);
    res.status(500).json({ message: 'Error retrieving investment transactions', error: error.message });
  }
};

// @desc    Create an investment transaction
// @route   POST /api/investments/transactions
// @access  Private
exports.createInvestmentTransaction = async (req, res) => {
  try {
    const userId = req.user._id;
    const {
      investmentId,
      type,
      amount,
      quantity,
      pricePerUnit,
      dateTime,
      note
    } = req.body;

    if (!investmentId || !type || amount === undefined) {
      return res.status(400).json({ message: 'investmentId, type, and amount are required' });
    }

    const clientId = resolveClientId(req);
    const preCheck = await checkExistingOwnership(InvestmentTransaction, clientId, userId);
    if (preCheck.status === 'conflict') {
      return res.status(409).json({ message: 'Investment transaction identifier conflict' });
    }
    if (preCheck.status === 'replay') {
      return res.status(200).json(serializeDoc(preCheck.doc));
    }

    // Validate that the parent investment belongs to the authenticated user
    const parentInv = await Investment.findOne({ _id: investmentId, userId });
    if (!parentInv) {
      return res.status(404).json({ message: 'Investment not found or not owned by user' });
    }

    const invTx = new InvestmentTransaction({
      _id: clientId || generateId(),
      userId,
      investmentId,
      type,
      amount,
      quantity: quantity !== undefined ? quantity : 0,
      pricePerUnit: pricePerUnit !== undefined ? pricePerUnit : 0,
      dateTime: dateTime ? new Date(dateTime) : new Date(),
      note: note || null
    });

    const saveResult = await saveIdempotent(InvestmentTransaction, invTx, userId);
    if (saveResult.conflict) {
      return res.status(409).json({ message: 'Investment transaction identifier conflict' });
    }
    if (saveResult.replay) {
      return res.status(200).json(serializeDoc(saveResult.doc));
    }
    res.status(201).json(serializeDoc(invTx));
  } catch (error) {
    console.error('createInvestmentTransaction error:', error);
    res.status(500).json({ message: 'Error creating investment transaction', error: error.message });
  }
};

// @desc    Delete an investment transaction
// @route   DELETE /api/investments/transactions/:id
// @access  Private
exports.deleteInvestmentTransaction = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;

    const tx = await InvestmentTransaction.findOneAndDelete({ _id: id, userId });
    if (!tx) {
      return res.status(404).json({ message: 'Investment transaction not found or unauthorized' });
    }

    res.json({ message: 'Investment transaction deleted successfully', id });
  } catch (error) {
    console.error('deleteInvestmentTransaction error:', error);
    res.status(500).json({ message: 'Error deleting investment transaction', error: error.message });
  }
};
