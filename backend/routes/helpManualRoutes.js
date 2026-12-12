const express = require('express');
const multer = require('multer');
const router = express.Router();
const helpManuals = require('../controllers/helpManualController');
const { protect } = require('../middlewares/authMiddleware');
const { keepTenantContext } = require('../middlewares/tenantContext');

// Help: no screen permission of its own (config/apiPermissions.js has no rule for it); the
// controller shows each user the manuals of their modules, and only administrators change them.
router.use(protect);

// The upload keeps the request's tenant context (multer finishes outside it).
const receivePdf = keepTenantContext(multer({
    storage: multer.memoryStorage(),
    // One byte more: multer refuses a file that only just reaches the limit
    limits: { fileSize: helpManuals.MAX_MANUAL_BYTES + 1, files: 1 }
}).single('file'));
const uploadPdf = (req, res, next) => receivePdf(req, res, (error) => {
    if (!error) return next();
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    return res.status(400).json({ message: tooLarge ? 'This PDF is larger than 15 MB. Reduce its size and upload it again.' : 'The file could not be uploaded.' });
});

router.get('/', helpManuals.list);
// Checked before the file is read, so nobody else can make the server take in large files.
router.post('/', helpManuals.requireManualAdmin, uploadPdf, helpManuals.upload);
router.post('/restore-supplied', helpManuals.restoreSupplied);
router.get('/:id/file', helpManuals.openFile);
router.delete('/:id', helpManuals.remove);

module.exports = router;
