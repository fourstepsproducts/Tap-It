const Notification = require('../models/Notification');
const { serializeDoc, serializeDocs } = require('../utils/serializer');
const { generateId } = require('../utils/idGenerator');

// @desc    Get user notifications
// @route   GET /api/notifications
// @access  Private
exports.getNotifications = async (req, res) => {
  try {
    const userId = req.user._id;
    const { isRead } = req.query;

    const query = { userId };
    if (isRead !== undefined) {
      query.isRead = isRead === 'true';
    }

    const notifications = await Notification.find(query)
      .sort({ createdAt: -1 })
      .limit(Math.max(1, Number(req.query.limit) || 20))
      .lean();

    res.json(serializeDocs(notifications));
  } catch (error) {
    console.error('getNotifications error:', error);
    res.status(500).json({ message: 'Error retrieving notifications', error: error.message });
  }
};

// @desc    Create a notification
// @route   POST /api/notifications
// @access  Private
exports.createNotification = async (req, res) => {
  try {
    const {
      userId,
      title,
      message,
      type,
      settlementId,
      scheduledDate,
      isRead,
      $id
    } = req.body;

    const targetUserId = userId || req.user.id;
    if (typeof targetUserId !== 'string') return res.status(400).json({ message: 'Invalid notification recipient' });
    if (targetUserId !== req.user.id) {
      const payer = req.user.id;
      const allowed = type === 'settlement' && typeof settlementId === 'string'
        ? await require('../models/DutchSettlement').exists({ _id: settlementId, payerId: payer, receiverId: targetUserId })
        : type === 'nudge' && typeof targetUserId === 'string' && await require('../models/LedgerTransaction').exists({
          $or: [{ senderId: payer, receiverId: targetUserId }, { senderId: targetUserId, receiverId: payer }]
        });
      if (!allowed) {
        return res.status(403).json({ message: 'Unauthorized notification recipient' });
      }
    }

    if (!title || !message) {
      return res.status(400).json({ message: 'title and message are required' });
    }

    const notification = new Notification({
      _id: $id || generateId(),
      userId: targetUserId,
      title,
      message,
      type: type || 'general',
      settlementId: settlementId || null,
      scheduledDate: scheduledDate ? new Date(scheduledDate) : null,
      isRead: !!isRead
    });

    await notification.save();
    res.status(201).json(serializeDoc(notification));
  } catch (error) {
    console.error('createNotification error:', error);
    res.status(500).json({ message: 'Error creating notification', error: error.message });
  }
};

// @desc    Mark a notification as read
// @route   PATCH /api/notifications/:id/read
// @access  Private
exports.markAsRead = async (req, res) => {
  try {
    const userId = req.user._id;
    const { id } = req.params;

    const notification = await Notification.findOneAndUpdate(
      { _id: id, userId },
      { $set: { isRead: true } },
      { returnDocument: 'after' }
    );

    if (!notification) {
      return res.status(404).json({ message: 'Notification not found or unauthorized' });
    }

    res.json(serializeDoc(notification));
  } catch (error) {
    console.error('markAsRead error:', error);
    res.status(500).json({ message: 'Error marking notification as read', error: error.message });
  }
};

// @desc    Mark all user notifications as read
// @route   PATCH /api/notifications/read-all
// @access  Private
exports.markAllAsRead = async (req, res) => {
  try {
    const userId = req.user._id;
    const result = await Notification.updateMany(
      { userId, isRead: false },
      { $set: { isRead: true } }
    );

    res.json({ message: 'All notifications marked as read', modifiedCount: result.modifiedCount });
  } catch (error) {
    console.error('markAllAsRead error:', error);
    res.status(500).json({ message: 'Error updating notifications', error: error.message });
  }
};
