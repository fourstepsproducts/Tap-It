const Goal = require('../models/Goal');
const { serializeDoc, serializeDocs } = require('../utils/serializer');
const { generateId } = require('../utils/idGenerator');

// @desc    Get user goals
// @route   GET /api/goals
// @access  Private
exports.getGoals = async (req, res) => {
  try {
    const userId = req.user._id;
    const goals = await Goal.find({ userId }).sort({ createdAt: -1 }).lean();
    res.json(serializeDocs(goals));
  } catch (error) {
    console.error('getGoals error:', error);
    res.status(500).json({ message: 'Error retrieving goals', error: error.message });
  }
};

// @desc    Create a goal
// @route   POST /api/goals
// @access  Private
exports.createGoal = async (req, res) => {
  try {
    const userId = req.user._id;
    const {
      title,
      name,
      targetAmount,
      savedAmount,
      currentAmount,
      targetDate,
      deadline,
      icon,
      isCompleted,
      completedAt,
      $id
    } = req.body;

    const goalTitle = title || name;
    if (!goalTitle || targetAmount === undefined) {
      return res.status(400).json({ message: 'title and targetAmount are required' });
    }

    const finalSaved = savedAmount !== undefined ? savedAmount : (currentAmount !== undefined ? currentAmount : 0);
    const finalDate = targetDate ? new Date(targetDate) : (deadline ? new Date(deadline) : null);

    const goal = new Goal({
      _id: $id || generateId(),
      userId,
      title: goalTitle,
      targetAmount,
      savedAmount: finalSaved,
      targetDate: finalDate,
      icon: icon || '🎯',
      isCompleted: !!isCompleted,
      completedAt: completedAt ? new Date(completedAt) : null
    });

    await goal.save();
    res.status(201).json(serializeDoc(goal));
  } catch (error) {
    console.error('createGoal error:', error);
    res.status(500).json({ message: 'Error creating goal', error: error.message });
  }
};

// @desc    Update a goal
// @route   PUT /api/goals/:id
// @access  Private
exports.updateGoal = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;
    const updates = { ...req.body };

    delete updates._id;
    delete updates.$id;
    delete updates.userId;

    if (updates.name && !updates.title) updates.title = updates.name;
    if (updates.currentAmount !== undefined && updates.savedAmount === undefined) {
      updates.savedAmount = updates.currentAmount;
    }
    if (updates.deadline && !updates.targetDate) {
      updates.targetDate = new Date(updates.deadline);
    }

    const goal = await Goal.findOneAndUpdate(
      { _id: id, userId },
      { $set: updates },
      { returnDocument: 'after' }
    );

    if (!goal) {
      return res.status(404).json({ message: 'Goal not found or unauthorized' });
    }

    res.json(serializeDoc(goal));
  } catch (error) {
    console.error('updateGoal error:', error);
    res.status(500).json({ message: 'Error updating goal', error: error.message });
  }
};

// @desc    Delete a goal
// @route   DELETE /api/goals/:id
// @access  Private
exports.deleteGoal = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;

    const goal = await Goal.findOneAndDelete({ _id: id, userId });
    if (!goal) {
      return res.status(404).json({ message: 'Goal not found or unauthorized' });
    }

    res.json({ message: 'Goal deleted successfully', id });
  } catch (error) {
    console.error('deleteGoal error:', error);
    res.status(500).json({ message: 'Error deleting goal', error: error.message });
  }
};
