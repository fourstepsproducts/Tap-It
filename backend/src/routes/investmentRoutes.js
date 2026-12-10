const express = require('express');
const router = express.Router();
const investmentController = require('../controllers/investmentController');
const { protect } = require('../middleware/authMiddleware');

router.use(protect);

// Specific sub-routes for Investment Transactions (must be mounted before /:id)
router.get('/transactions', investmentController.getInvestmentTransactions);
router.post('/transactions', investmentController.createInvestmentTransaction);
router.delete('/transactions/:id', investmentController.deleteInvestmentTransaction);

// Primary Investment CRUD
router.get('/', investmentController.getInvestments);
router.post('/', investmentController.createInvestment);
router.delete('/', investmentController.deleteAllInvestments);
router.put('/:id', investmentController.updateInvestment);
router.delete('/:id', investmentController.deleteInvestment);

module.exports = router;
