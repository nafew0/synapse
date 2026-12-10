const rateLimit = require('express-rate-limit');
const { limiterCache } = require('@librechat/api');

const SKILL_BUILDER_WINDOW_MS = 15 * 60 * 1000;
const SKILL_BUILDER_MAX = parseInt(process.env.SKILL_BUILDER_USER_MAX) || 20;

/** Each draft is a paid model call, so cap drafts per user per 15 minutes. */
const skillBuilderLimiter = rateLimit({
  windowMs: SKILL_BUILDER_WINDOW_MS,
  max: SKILL_BUILDER_MAX,
  handler: (_req, res) => {
    res.status(429).json({ error: 'Too many skill drafts. Try again in a few minutes.' });
  },
  keyGenerator: (req) => req.user?.id,
  store: limiterCache('skill_builder_limiter'),
});

module.exports = { skillBuilderLimiter };
