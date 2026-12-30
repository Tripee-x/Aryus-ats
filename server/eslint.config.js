// CommonJS flat config. It mirrors client/eslint.config.js's shape (js.configs.recommended,
// defineConfig/globalIgnores from eslint/config), with Node globals and sourceType
// commonjs since this half of the app has no bundler and no import/export syntax.
const js = require('@eslint/js');
const globals = require('globals');
const { defineConfig, globalIgnores } = require('eslint/config');

// Files that still hold unused variables or empty blocks. Only those two rules are off
// for them: rules that catch real errors (no-undef, no-dupe-keys) apply everywhere.
// This list is a backlog and should only shrink.
const PRE_EXISTING_DEBT = [
  'utils/resumeViewerUrl.js',
  'controllers/adminDashboardController.js',
  'controllers/authController.js',
  'controllers/candidateAiController.js',
  'controllers/candidateController.js',
  'controllers/interviewController.js',
  'controllers/jobRecommendationController.js',
  'controllers/notificationController.js',
  'controllers/userController.js',
  'controllers/videoRoomController.js',
  'controllers/volumeHiringController.js',
  'services/emailService.js',
  'services/multiAiProviderService.js',
  'services/parsedTalentPool.js',
];

module.exports = defineConfig([
  globalIgnores(['node_modules', 'uploads', 'coverage']),
  {
    files: ['**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^_' }],
    },
  },
  {
    files: PRE_EXISTING_DEBT,
    rules: { 'no-unused-vars': 'off', 'no-empty': 'off' },
  },
]);
