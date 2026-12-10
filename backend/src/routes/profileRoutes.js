const express = require('express');
const router = express.Router();
const profileController = require('../controllers/profileController');
const { protect } = require('../middleware/authMiddleware');

router.use(protect);

router.get('/me', profileController.getMyProfile);
router.put('/me', profileController.updateMyProfile);
router.get('/search', profileController.searchProfiles);
router.post('/batch', profileController.getProfilesByIds);

module.exports = router;
