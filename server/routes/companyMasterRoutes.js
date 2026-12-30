const express = require('express');
const router = express.Router();
const companyMasterController = require('../controllers/companyMasterController');

router.get('/', companyMasterController.getCompaniesMaster);
router.get('/:id', companyMasterController.getCompanyMasterById);

module.exports = router;
