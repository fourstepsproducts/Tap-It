const express = require('express');
const router = express.Router();
const dutchController = require('../controllers/dutchController');
const { protect } = require('../middleware/authMiddleware');

router.use(protect);

// User-scoped reset
router.delete('/', dutchController.deleteAllDutchData);

// Groups
router.get('/groups', dutchController.getMyGroups);
router.post('/groups', dutchController.createGroup);
router.post('/groups/join', dutchController.joinGroupByInviteCode);
router.get('/groups/:id', dutchController.getGroupById);
router.put('/groups/:id', dutchController.updateGroup);
router.delete('/groups/:id', dutchController.deleteGroup);

// Expenses
router.get('/expenses', dutchController.getAllExpenses);
router.get('/groups/:groupId/expenses', dutchController.getGroupExpenses);
router.post('/groups/:groupId/expenses', dutchController.createExpense);
router.patch('/expenses/:id/status', dutchController.updateExpenseStatus);

// Settlements
router.get('/settlements', dutchController.getAllSettlements);
router.get('/groups/:groupId/settlements', dutchController.getGroupSettlements);
router.post('/groups/:groupId/settlements', dutchController.settleDebt);
router.patch('/settlements/:id/status', dutchController.updateSettlementStatus);

module.exports = router;
