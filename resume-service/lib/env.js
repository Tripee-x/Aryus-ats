const path = require('path');
require('dotenv').config({
    path: process.env.RESUME_ENV_FILE ? path.resolve(process.env.RESUME_ENV_FILE) : path.join(__dirname, '..', '.env'),
    quiet: true,
});
