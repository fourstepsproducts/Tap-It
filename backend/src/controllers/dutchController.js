const DutchGroup = require('../models/DutchGroup');
const DutchExpense = require('../models/DutchExpense');
const DutchSettlement = require('../models/DutchSettlement');
const { serializeDoc, serializeDocs } = require('../utils/serializer');
const { generateId } = require('../utils/idGenerator');
const { page, dateRange } = require('./collectionFilters');

// ================= Dutch Groups =================

// @desc    Get groups current user is a member of
// @route   GET /api/dutch/groups
// @access  Private
exports.getMyGroups = async (req, res) => {
  try {
    const userId = req.user._id;
    const groups = await page(
      DutchGroup,
      { $or: [{ createdBy: userId }, { members: userId }] },
      'createdAt',
      req.query
    );

    res.json(serializeDocs(groups));
  } catch (error) {
    console.error('getMyGroups error:', error);
    res.status(500).json({ message: 'Error retrieving Dutch groups', error: error.message });
  }
};

// @desc    Get single Dutch group by ID
// @route   GET /api/dutch/groups/:id
// @access  Private
exports.getGroupById = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;

    const group = await DutchGroup.findOne({
      _id: id,
      $or: [{ createdBy: userId }, { members: userId }]
    }).lean();

    if (!group) {
      return res.status(404).json({ message: 'Group not found or unauthorized' });
    }

    res.json(serializeDoc(group));
  } catch (error) {
    console.error('getGroupById error:', error);
    res.status(500).json({ message: 'Error retrieving group', error: error.message });
  }
};

// @desc    Create a Dutch group
// @route   POST /api/dutch/groups
// @access  Private
exports.createGroup = async (req, res) => {
  try {
    const userId = req.user._id;
    const { name, members, icon, type, currency, inviteCode, $id } = req.body;

    if (!name) {
      return res.status(400).json({ message: 'Group name is required' });
    }

    const memberSet = new Set(Array.isArray(members) ? members : []);
    memberSet.add(userId);

    const group = new DutchGroup({
      _id: $id || generateId(),
      name,
      createdBy: userId,
      members: Array.from(memberSet),
      type: type || 'trip',
      currency: currency || 'INR',
      inviteCode: inviteCode || generateId().substring(0, 8).toUpperCase(),
      icon: icon || null
    });

    await group.save();
    res.status(201).json(serializeDoc(group));
  } catch (error) {
    console.error('createGroup error:', error);
    res.status(500).json({ message: 'Error creating Dutch group', error: error.message });
  }
};

// @desc    Join group using inviteCode
// @route   POST /api/dutch/groups/join
// @access  Private
exports.joinGroupByInviteCode = async (req, res) => {
  try {
    const userId = req.user._id;
    const { inviteCode } = req.body;

    if (!inviteCode) {
      return res.status(400).json({ message: 'inviteCode is required' });
    }

    const group = await DutchGroup.findOne({ inviteCode: inviteCode.trim().toUpperCase() });
    if (!group) {
      return res.status(404).json({ message: 'Group with this invite code not found' });
    }

    if (!group.members.includes(userId)) {
      group.members.push(userId);
      await group.save();
    }

    res.json(serializeDoc(group));
  } catch (error) {
    console.error('joinGroupByInviteCode error:', error);
    res.status(500).json({ message: 'Error joining group', error: error.message });
  }
};

// @desc    Update a Dutch group (only creator or member)
// @route   PUT /api/dutch/groups/:id
// @access  Private
exports.updateGroup = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;
    const updates = Object.fromEntries(['name', 'icon', 'type', 'currency', 'members']
      .filter(field => Object.hasOwn(req.body, field)).map(field => [field, req.body[field]]));

    const group = await DutchGroup.findOneAndUpdate(
      { _id: id, createdBy: userId },
      { $set: updates },
      { returnDocument: 'after' }
    );

    if (!group) {
      return res.status(404).json({ message: 'Group not found or unauthorized' });
    }

    res.json(serializeDoc(group));
  } catch (error) {
    console.error('updateGroup error:', error);
    res.status(500).json({ message: 'Error updating group', error: error.message });
  }
};

// @desc    Delete a Dutch group (only creator)
// @route   DELETE /api/dutch/groups/:id
// @access  Private
exports.deleteGroup = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;

    const group = await DutchGroup.findOneAndDelete({ _id: id, createdBy: userId });
    if (!group) {
      return res.status(404).json({ message: 'Group not found or only creator can delete' });
    }

    // Also remove related expenses and settlements
    await DutchExpense.deleteMany({ groupId: id });
    await DutchSettlement.deleteMany({ groupId: id });

    res.json({ message: 'Group and related expenses deleted successfully', id });
  } catch (error) {
    console.error('deleteGroup error:', error);
    res.status(500).json({ message: 'Error deleting group', error: error.message });
  }
};

// @desc    Delete all Dutch data belonging to or created by user (user-scoped reset)
// @route   DELETE /api/dutch
// @access  Private
exports.deleteAllDutchData = async (req, res) => {
  try {
    const userId = req.user._id;
    const dtFilter = dateRange(req.query, 'dateTime');
    const createdFilter = dateRange(req.query, 'createdAt');

    // 1. Find all groups created by user
    const userCreatedGroups = await DutchGroup.find({ createdBy: userId, ...createdFilter }, '_id').lean();
    const groupIds = userCreatedGroups.map(g => g._id);

    // 2. Delete expenses and settlements belonging to these groups
    let deletedExpenses = 0;
    let deletedSettlements = 0;
    if (groupIds.length > 0) {
      const expRes = await DutchExpense.deleteMany({ groupId: { $in: groupIds }, ...dtFilter });
      const setRes = await DutchSettlement.deleteMany({ groupId: { $in: groupIds }, ...dtFilter });
      deletedExpenses += expRes.deletedCount;
      deletedSettlements += setRes.deletedCount;
    }

    // 3. Also delete user created expenses & settlements in other groups
    const expUserRes = await DutchExpense.deleteMany({ createdBy: userId, ...dtFilter });
    const setPayerRes = await DutchSettlement.deleteMany({ payerId: userId, ...dtFilter });
    const setReceiverRes = await DutchSettlement.deleteMany({ receiverId: userId, ...dtFilter });
    deletedExpenses += expUserRes.deletedCount;
    deletedSettlements += setPayerRes.deletedCount + setReceiverRes.deletedCount;

    // 4. Remove user from groups they joined as a member (only on full reset)
    if (!Object.keys(createdFilter).length) {
      await DutchGroup.updateMany(
        { members: userId, createdBy: { $ne: userId } },
        { $pull: { members: userId } }
      );
    }

    // 5. Delete user created groups
    const groupRes = await DutchGroup.deleteMany({ createdBy: userId, ...createdFilter });

    res.json({
      message: 'All Dutch data for user deleted successfully',
      deletedGroups: groupRes.deletedCount,
      deletedExpenses,
      deletedSettlements
    });
  } catch (error) {
    console.error('deleteAllDutchData error:', error);
    res.status(500).json({ message: 'Error resetting Dutch data', error: error.message });
  }
};

// ================= Dutch Expenses =================

// @desc    Get all expenses across user's groups
// @route   GET /api/dutch/expenses
// @access  Private
exports.getAllExpenses = async (req, res) => {
  try {
    const userId = req.user._id;
    const groups = await DutchGroup.find(
      { $or: [{ createdBy: userId }, { members: userId }] },
      '_id'
    ).lean();
    const groupIds = groups.map(g => g._id);
    if (!groupIds.length) return res.json([]);

    const expenses = await page(
      DutchExpense,
      { groupId: { $in: groupIds } },
      'dateTime',
      req.query
    );
    res.json(serializeDocs(expenses));
  } catch (error) {
    console.error('getAllExpenses error:', error);
    res.status(500).json({ message: 'Error retrieving expenses', error: error.message });
  }
};

// @desc    Get expenses for a group
// @route   GET /api/dutch/groups/:groupId/expenses
// @access  Private
exports.getGroupExpenses = async (req, res) => {
  try {
    const userId = req.user._id;
    const { groupId } = req.params;

    const group = await DutchGroup.findOne({
      _id: groupId,
      $or: [{ createdBy: userId }, { members: userId }]
    });

    if (!group) {
      return res.status(403).json({ message: 'Access denied to group expenses' });
    }

    const expenses = await page(DutchExpense, { groupId }, 'dateTime', req.query);

    res.json(serializeDocs(expenses));
  } catch (error) {
    console.error('getGroupExpenses error:', error);
    res.status(500).json({ message: 'Error retrieving expenses', error: error.message });
  }
};

// @desc    Create an expense in a group
// @route   POST /api/dutch/groups/:groupId/expenses
// @access  Private
exports.createExpense = async (req, res) => {
  try {
    const userId = req.user._id;
    const { groupId } = req.params;
    const {
      description,
      amount,
      payerId,
      paidBy,
      splitType,
      splitData,
      category,
      dateTime,
      date,
      status,
      $id
    } = req.body;

    // Verify caller is member or creator of the group
    const group = await DutchGroup.findOne({
      _id: groupId,
      $or: [{ createdBy: userId }, { members: userId }]
    });

    if (!group) {
      return res.status(403).json({ message: 'Access denied: not a group member' });
    }

    if (!description || amount === undefined) {
      return res.status(400).json({ message: 'description and amount are required' });
    }

    const expense = new DutchExpense({
      _id: $id || generateId(),
      groupId,
      payerId: payerId || paidBy || userId,
      description,
      amount,
      category: category || 'General',
      splitType: splitType || 'equal',
      splitData: splitData || {},
      dateTime: dateTime ? new Date(dateTime) : (date ? new Date(date) : new Date()),
      createdBy: userId,
      status: status || 'active'
    });

    await expense.save();
    res.status(201).json(serializeDoc(expense));
  } catch (error) {
    console.error('createExpense error:', error);
    res.status(500).json({ message: 'Error creating expense', error: error.message });
  }
};

// @desc    Update Dutch expense status
// @route   PATCH /api/dutch/expenses/:id/status
// @access  Private
exports.updateExpenseStatus = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ message: 'status is required' });
    }

    const expense = await DutchExpense.findById(id);
    if (!expense) {
      return res.status(404).json({ message: 'Expense not found' });
    }

    // Caller must be a member or creator of the associated group
    const group = await DutchGroup.findOne({
      _id: expense.groupId,
      $or: [{ createdBy: userId }, { members: userId }]
    });

    if (!group) {
      return res.status(403).json({ message: 'Access denied: not a member of the group' });
    }

    expense.status = status;
    await expense.save();

    res.json(serializeDoc(expense));
  } catch (error) {
    console.error('updateExpenseStatus error:', error);
    res.status(500).json({ message: 'Error updating expense status', error: error.message });
  }
};

// ================= Dutch Settlements =================

// @desc    Get all settlements across user's groups
// @route   GET /api/dutch/settlements
// @access  Private
exports.getAllSettlements = async (req, res) => {
  try {
    const userId = req.user._id;
    const groups = await DutchGroup.find(
      { $or: [{ createdBy: userId }, { members: userId }] },
      '_id'
    ).lean();
    const groupIds = groups.map(g => g._id);
    if (!groupIds.length) return res.json([]);

    const settlements = await page(
      DutchSettlement,
      { groupId: { $in: groupIds } },
      'dateTime',
      req.query
    );
    res.json(serializeDocs(settlements));
  } catch (error) {
    console.error('getAllSettlements error:', error);
    res.status(500).json({ message: 'Error retrieving settlements', error: error.message });
  }
};

// @desc    Get settlements for a group
// @route   GET /api/dutch/groups/:groupId/settlements
// @access  Private
exports.getGroupSettlements = async (req, res) => {
  try {
    const userId = req.user._id;
    const { groupId } = req.params;

    const group = await DutchGroup.findOne({
      _id: groupId,
      $or: [{ createdBy: userId }, { members: userId }]
    });

    if (!group) {
      return res.status(403).json({ message: 'Access denied to group settlements' });
    }

    const settlements = await page(DutchSettlement, { groupId }, 'dateTime', req.query);

    res.json(serializeDocs(settlements));
  } catch (error) {
    console.error('getGroupSettlements error:', error);
    res.status(500).json({ message: 'Error retrieving settlements', error: error.message });
  }
};

// @desc    Create a settlement
// @route   POST /api/dutch/groups/:groupId/settlements
// @access  Private
exports.settleDebt = async (req, res) => {
  try {
    const userId = req.user._id;
    const { groupId } = req.params;
    const {
      payerId,
      receiverId,
      fromUserId,
      toUserId,
      amount,
      method,
      status,
      expenseId,
      dateTime,
      date,
      $id
    } = req.body;

    // Verify caller is member or creator of the group
    const group = await DutchGroup.findOne({
      _id: groupId,
      $or: [{ createdBy: userId }, { members: userId }]
    });

    if (!group) {
      return res.status(403).json({ message: 'Access denied: not a group member' });
    }

    const finalPayerId = payerId || fromUserId || userId;
    const finalReceiverId = receiverId || toUserId;

    if (!finalReceiverId || amount === undefined) {
      return res.status(400).json({ message: 'receiverId and amount are required' });
    }

    if (finalPayerId !== userId || !group.members.includes(finalReceiverId)) {
      return res.status(403).json({ message: 'Invalid settlement participants' });
    }
    const settlement = new DutchSettlement({
      _id: $id || generateId(),
      groupId,
      payerId: finalPayerId,
      receiverId: finalReceiverId,
      amount,
      method: method || 'cash',
      status: status || 'completed',
      expenseId: expenseId || null,
      dateTime: dateTime ? new Date(dateTime) : (date ? new Date(date) : new Date())
    });

    await settlement.save();
    res.status(201).json(serializeDoc(settlement));
  } catch (error) {
    console.error('settleDebt error:', error);
    res.status(500).json({ message: 'Error recording settlement', error: error.message });
  }
};

// @desc    Update Dutch settlement status
// @route   PATCH /api/dutch/settlements/:id/status
// @access  Private
exports.updateSettlementStatus = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;
    const { status } = req.body;

    if (!status) {
      return res.status(400).json({ message: 'status is required' });
    }

    const settlement = await DutchSettlement.findById(id);
    if (!settlement) {
      return res.status(404).json({ message: 'Settlement not found' });
    }

    // Caller must be a member or creator of the associated group
    const group = await DutchGroup.findOne({
      _id: settlement.groupId,
      $or: [{ createdBy: userId }, { members: userId }]
    });

    if (!group) {
      return res.status(403).json({ message: 'Access denied: not a member of the group' });
    }

    settlement.status = status;
    await settlement.save();

    res.json(serializeDoc(settlement));
  } catch (error) {
    console.error('updateSettlementStatus error:', error);
    res.status(500).json({ message: 'Error updating settlement status', error: error.message });
  }
};
