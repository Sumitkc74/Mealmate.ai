import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate';
import { asyncHandler } from '../utils/asyncHandler';
import { getAssistantReply } from '../services/aiClient';
import {
  GuestGenDemoRunner,
  MongoGuestGenDemoCounterStore,
  guestGenDemoConfig,
} from '../services/guestGenDemo';

/**
 * Public generative AI demo endpoints (guests only need these; signed-in
 * users have the real assistant). OFF by default — see
 * services/guestGenDemo.ts and docs/GENERATIVE_DEMO_PROPOSAL.md. While
 * off, status says so plainly and run never calls the AI service, so
 * enabling is only the GUEST_GEN_DEMO_ENABLED env flip.
 */

const runner = new GuestGenDemoRunner(
  () => guestGenDemoConfig(),
  async ({ instruction, pantry, allergies, dietaryPreferences }) => {
    const context = [
      pantry.length ? `Pantry items: ${pantry.join(', ')}.` : '',
      allergies.length ? `Allergies to avoid: ${allergies.join(', ')}.` : '',
      dietaryPreferences.length
        ? `Dietary preferences: ${dietaryPreferences.join(', ')}.`
        : '',
    ]
      .filter(Boolean)
      .join(' ');
    const reply = await getAssistantReply({
      messages: [
        { role: 'user', content: context ? `${instruction} ${context}` : instruction },
      ],
      pantry,
      dietary_preferences: dietaryPreferences,
      allergies,
    });
    // A fallback (non-LLM) reply is not a generative demo answer.
    if (reply.strategy !== 'llm') throw new Error('demo generator unavailable');
    return reply.reply;
  },
  () => new Date(),
  new MongoGuestGenDemoCounterStore()
);

const runSchema = z.object({
  promptId: z.string().trim().min(1).max(50),
  pantry: z.array(z.string().trim().max(60)).max(50).optional(),
  allergies: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  dietaryPreferences: z
    .array(z.string().trim().min(1).max(40))
    .max(20)
    .optional(),
});

const router = Router();

router.get(
  '/status',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, demo: await runner.status(req.ip ?? 'unknown') });
  })
);

router.post(
  '/run',
  validate({ body: runSchema }),
  asyncHandler(async (req, res) => {
    const outcome = await runner.run({
      ip: req.ip ?? 'unknown',
      promptId: req.body.promptId,
      pantry: req.body.pantry,
      allergies: req.body.allergies,
      dietaryPreferences: req.body.dietaryPreferences,
    });
    res.setHeader('Cache-Control', 'no-store');
    // Always 200 with a plain-English message: capped/disabled/failed
    // are expected demo states the client shows as-is, not errors.
    res.json({ success: true, demo: outcome });
  })
);

export default router;
