const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth');
const {
  requestRecovery,
  resetPassword,
  register,
  login,
  getMe,
  logout,
} = require('../controllers/authController');

router.post('/forgot-password', requestRecovery);
router.post('/reset-password', resetPassword);
router.post('/register', register);
router.post('/login', login);
router.get('/me', authMiddleware, getMe);
router.post('/logout', authMiddleware, logout);

module.exports = router;
