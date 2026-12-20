import { Router } from 'express';
import {
  forgotPassword,
  getMe,
  login,
  logout,
  register,
  resendVerification,
} from '../controllers/authController.js';

const router = Router();

router.post('/register', register);
router.post('/login', login);
router.post('/resend-verification', resendVerification);
router.post('/password-reset', forgotPassword);
router.post('/logout', logout);
router.get('/me', getMe);

export default router;
