const express = require('express');
const router = express.Router();
const { getPricingInsights, getRevenueAnalytics } = require('../controllers/pricingAnalyticsController');
const { protect } = require('../middlewares/authMiddleware');

router.get('/revenue-analytics', protect, getRevenueAnalytics);
router.get('/pricing-insights', protect, getPricingInsights);

module.exports = router;
