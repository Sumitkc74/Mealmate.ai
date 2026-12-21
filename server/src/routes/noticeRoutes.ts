import { Router } from 'express';
import { protect } from '../middleware/authMiddleware';
import { asyncHandler } from '../utils/asyncHandler';
import { UserNotice } from '../models/UserNotice';

const router = Router();

router.get(
  '/',
  protect,
  asyncHandler(async (req, res) => {
    const notices = await UserNotice.find({ user: req.user!.sub, readAt: null })
      .sort({ createdAt: -1 })
      .limit(20);
    res.json({ success: true, notices });
  })
);

router.post(
  '/:id/read',
  protect,
  asyncHandler<{ id: string }>(async (req, res) => {
    await UserNotice.updateOne(
      { _id: req.params.id, user: req.user!.sub },
      { $set: { readAt: new Date() } }
    );
    res.json({ success: true });
  })
);

export default router;
