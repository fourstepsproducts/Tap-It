const express = require('express');
const router = express.Router();
const ledgerController = require('../controllers/ledgerController');
const { protect } = require('../middleware/authMiddleware');

router.use(protect);

router.get('/', ledgerController.getLedgerTransactions);
router.post('/', ledgerController.createLedgerTransaction);
router.delete('/', ledgerController.deleteAllLedgerTransactions);
router.put('/person', ledgerController.updateLedgerPerson);
router.delete('/person/:name', ledgerController.deleteLedgerPerson);
router.patch('/:id/status', ledgerController.updateLedgerStatus);
router.delete('/:id', ledgerController.deleteLedgerTransaction);

module.exports = router;
