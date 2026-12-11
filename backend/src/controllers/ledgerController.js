const { page, dateRange } = require('./collectionFilters');
const LedgerTransaction = require('../models/LedgerTransaction');
const { serializeDoc, serializeDocs } = require('../utils/serializer');
const {
  resolveClientId,
  checkExistingOwnership,
  saveIdempotent,
  generateId,
} = require('../utils/idempotency');

// @desc    Get user ledger transactions with optional filters
// @route   GET /api/ledger
// @access  Private
exports.getLedgerTransactions = async (req, res) => {
  try {
    const userId = req.user._id;
    const { status, person } = req.query;

    const query = {
      $or: [
        { creatorId: userId },
        { senderId: userId },
        { receiverId: userId }
      ]
    };
    if (person) query.$and = [{ $or: [{ senderName: person }, { receiverName: person }] }];
    if (status) query.status = status;

    const records = await page(LedgerTransaction, query, 'dateTime', req.query);

    res.json(serializeDocs(records));
  } catch (error) {
    console.error('getLedgerTransactions error:', error);
    res.status(500).json({ message: 'Error retrieving ledger transactions', error: error.message });
  }
};

// @desc    Create a ledger transaction
// @route   POST /api/ledger
// @access  Private
exports.createLedgerTransaction = async (req, res) => {
  try {
    const userId = req.user._id;
    const {
      amount,
      type, // 'lent' or 'borrowed'
      person,
      senderId,
      receiverId,
      senderName,
      receiverName,
      senderPhone,
      receiverPhone,
      description,
      date,
      dateTime,
      status
    } = req.body;

    if (amount === undefined) {
      return res.status(400).json({ message: 'amount is required' });
    }

    const clientId = resolveClientId(req);
    const preCheck = await checkExistingOwnership(LedgerTransaction, clientId, userId, 'creatorId');
    if (preCheck.status === 'conflict') {
      return res.status(409).json({ message: 'Ledger transaction identifier conflict' });
    }
    if (preCheck.status === 'replay') {
      return res.status(200).json(serializeDoc(preCheck.doc));
    }

    const txDate = dateTime ? new Date(dateTime) : (date ? new Date(date) : new Date());

    let finalSenderId = senderId || '';
    let finalReceiverId = receiverId || '';
    let finalSenderName = senderName || '';
    let finalReceiverName = receiverName || '';

    if (type === 'lent') {
      finalSenderId = userId;
      finalReceiverName = person || receiverName || '';
    } else if (type === 'borrowed') {
      finalReceiverId = userId;
      finalSenderName = person || senderName || '';
    }

    if ((finalSenderId || finalReceiverId) && finalSenderId !== userId && finalReceiverId !== userId) {
      return res.status(403).json({ message: 'Caller must participate in a shared ledger record' });
    }
    const ledgerTx = new LedgerTransaction({
      _id: clientId || generateId(),
      creatorId: userId,
      senderId: finalSenderId,
      receiverId: finalReceiverId,
      senderName: finalSenderName,
      receiverName: finalReceiverName,
      senderPhone: senderPhone || '',
      receiverPhone: receiverPhone || '',
      amount,
      description: description || '',
      date: date || txDate.toISOString().split('T')[0],
      dateTime: txDate,
      status: status || 'pending'
    });

    const saveResult = await saveIdempotent(LedgerTransaction, ledgerTx, userId, 'creatorId');
    if (saveResult.conflict) {
      return res.status(409).json({ message: 'Ledger transaction identifier conflict' });
    }
    if (saveResult.replay) {
      return res.status(200).json(serializeDoc(saveResult.doc));
    }
    res.status(201).json(serializeDoc(ledgerTx));
  } catch (error) {
    console.error('createLedgerTransaction error:', error);
    res.status(500).json({ message: 'Error creating ledger transaction', error: error.message });
  }
};

// @desc    Update ledger transaction status
// @route   PATCH /api/ledger/:id/status
// @access  Private
exports.updateLedgerStatus = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ message: 'status is required' });
    }

    const tx = await LedgerTransaction.findOneAndUpdate(
      {
        _id: id,
        $or: [{ creatorId: userId }, { senderId: userId }, { receiverId: userId }]
      },
      { $set: { status } },
      { returnDocument: 'after' }
    );

    if (!tx) {
      return res.status(404).json({ message: 'Ledger transaction not found or unauthorized' });
    }

    res.json(serializeDoc(tx));
  } catch (error) {
    console.error('updateLedgerStatus error:', error);
    res.status(500).json({ message: 'Error updating ledger transaction status', error: error.message });
  }
};

// @desc    Delete a ledger transaction
// @route   DELETE /api/ledger/:id
// @access  Private
exports.deleteLedgerTransaction = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;

    const tx = await LedgerTransaction.findOneAndDelete({
      _id: id,
      $or: [{ creatorId: userId }, { senderId: userId }, { receiverId: userId }]
    });

    if (!tx) {
      return res.status(404).json({ message: 'Ledger transaction not found or unauthorized' });
    }

    res.json({ message: 'Ledger transaction deleted successfully', id });
  } catch (error) {
    console.error('deleteLedgerTransaction error:', error);
    res.status(500).json({ message: 'Error deleting ledger transaction', error: error.message });
  }
};

// @desc    Update person name across all ledger transactions
// @route   PUT /api/ledger/person
// @access  Private
exports.updateLedgerPerson = async (req, res) => {
  try {
    const userId = req.user._id;
    const { oldName, oldPhone, newName, newPhone } = req.body;
    const byPhone = typeof oldPhone === 'string' && oldPhone && !oldPhone.startsWith('local:');

    if (!oldName || !newName) {
      return res.status(400).json({ message: 'oldName and newName are required' });
    }

    const update1 = await LedgerTransaction.updateMany(
      { $or: [{ creatorId: userId }, { senderId: userId }, { receiverId: userId }], [byPhone ? 'senderPhone' : 'senderName']: byPhone ? oldPhone : oldName },
      { $set: { senderName: newName, ...(newPhone !== undefined && { senderPhone: newPhone }) } }
    );
    const update2 = await LedgerTransaction.updateMany(
      { $or: [{ creatorId: userId }, { senderId: userId }, { receiverId: userId }], [byPhone ? 'receiverPhone' : 'receiverName']: byPhone ? oldPhone : oldName },
      { $set: { receiverName: newName, ...(newPhone !== undefined && { receiverPhone: newPhone }) } }
    );

    res.json({ message: 'Person updated successfully', modifiedCount: update1.modifiedCount + update2.modifiedCount });
  } catch (error) {
    console.error('updateLedgerPerson error:', error);
    res.status(500).json({ message: 'Error updating person name in ledger', error: error.message });
  }
};

// @desc    Delete all ledger transactions for authenticated user (reset)
// @route   DELETE /api/ledger
// @access  Private
exports.deleteAllLedgerTransactions = async (req, res) => {
  try {
    const userId = req.user._id;
    const result = await LedgerTransaction.deleteMany({
      ...dateRange(req.query, 'dateTime'),
      $or: [{ creatorId: userId }, { senderId: userId }, { receiverId: userId }]
    });

    res.json({ message: 'All ledger transactions deleted', deletedCount: result.deletedCount });
  } catch (error) {
    console.error('deleteAllLedgerTransactions error:', error);
    res.status(500).json({ message: 'Error resetting ledger transactions', error: error.message });
  }
};

// @desc    Delete all ledger transactions for a person
// @route   DELETE /api/ledger/person/:name
// @access  Private
exports.deleteLedgerPerson = async (req, res) => {
  try {
    const userId = req.user._id;
    const { name } = req.params;
    const { phone } = req.query;
    const byPhone = typeof phone === 'string' && phone && !phone.startsWith('local:');

    const result = await LedgerTransaction.deleteMany({
      $and: [
        { $or: [{ creatorId: userId }, { senderId: userId }, { receiverId: userId }] },
        { $or: byPhone ? [{ senderPhone: phone }, { receiverPhone: phone }] : [{ senderName: name }, { receiverName: name }] }
      ]
    });

    res.json({ message: 'Person transactions deleted', deletedCount: result.deletedCount });
  } catch (error) {
    console.error('deleteLedgerPerson error:', error);
    res.status(500).json({ message: 'Error deleting person transactions', error: error.message });
  }
};
