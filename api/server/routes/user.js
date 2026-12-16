const express = require('express');
const {
  rejectReservedPluginAuth,
  createUserPreferencesHandler,
  createDisplayNameHandler,
  preAuthTenantMiddleware,
  requirePreAuthTenantContext,
} = require('@librechat/api');
const {
  updateUserPluginsController,
  resendVerificationController,
  getTermsStatusController,
  acceptTermsController,
  verifyEmailController,
  requestEmailChangeController,
  confirmEmailChangeController,
  deleteUserController,
  getUserController,
} = require('~/server/controllers/UserController');
const {
  verifyEmailLimiter,
  emailChangeLimiter,
  emailChangeSubmissionLimiter,
  emailChangeSubmissionIpLimiter,
  verifyEmailSubmissionLimiter,
  configMiddleware,
  strictConfigMiddleware,
  canDeleteAccount,
  requireJwtAuth,
} = require('~/server/middleware');

const { refuseEmailChange, refuseEmailVerification } = require('~/server/middleware/ssoOnly');
const settings = require('./settings');
const {
  HttpError: UsageHttpError,
  getMemberUsageSummary,
} = require('~/server/services/institutionUsage');
const { updateUserStatefulCodeEnvironment, updateUser } = require('~/models');

const router = express.Router();

const updateUserPreferences = createUserPreferencesHandler({
  updateStatefulCodeEnvironment: updateUserStatefulCodeEnvironment,
});

router.use('/settings', settings);
router.get('/', requireJwtAuth, getUserController);
router.get('/usage', requireJwtAuth, async (req, res) => {
  const tenantId = req.user?.tenantId;
  const userId = req.user?.id ?? req.user?._id?.toString();
  if (!tenantId || !userId) {
    return res.status(403).json({ error: 'Institution membership is required' });
  }

  try {
    const result = await getMemberUsageSummary({
      tenantId,
      userId,
      start: req.query.start,
      end: req.query.end,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof UsageHttpError) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    return res.status(500).json({ error: 'Failed to load your usage' });
  }
});
router.patch('/preferences', requireJwtAuth, configMiddleware, updateUserPreferences);
router.patch('/name', requireJwtAuth, strictConfigMiddleware, createDisplayNameHandler(updateUser));
router.get('/terms', requireJwtAuth, getTermsStatusController);
router.post('/terms/accept', requireJwtAuth, acceptTermsController);
router.post('/plugins', requireJwtAuth, rejectReservedPluginAuth, updateUserPluginsController);
router.delete('/delete', requireJwtAuth, canDeleteAccount, configMiddleware, deleteUserController);
router.post(
  '/email/change',
  refuseEmailChange,
  requireJwtAuth,
  emailChangeLimiter,
  strictConfigMiddleware,
  requestEmailChangeController,
);
router.post(
  '/email/verify',
  refuseEmailChange,
  emailChangeSubmissionIpLimiter,
  emailChangeSubmissionLimiter,
  confirmEmailChangeController,
);
router.post(
  '/verify',
  preAuthTenantMiddleware,
  requirePreAuthTenantContext,
  verifyEmailSubmissionLimiter,
  verifyEmailController,
);
router.post(
  '/verify/resend',
  refuseEmailVerification,
  preAuthTenantMiddleware,
  requirePreAuthTenantContext,
  verifyEmailLimiter,
  resendVerificationController,
);

module.exports = router;
