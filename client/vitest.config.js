import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Separate from vite.config.js on purpose: that file's `server.proxy` targets a running API on :4000,
// which a test run has no business depending on. jsdom is there because the component tests need a
// DOM. No setupFiles: a test that needs the '@testing-library/jest-dom' matchers imports them itself.
export default defineConfig({
    plugins: [react()],
    test: {
        environment: 'jsdom',
        include: ['src/**/*.test.{js,jsx,ts,tsx}'],
        // globals:true because @testing-library/jest-dom@7 (no separate
        // '/vitest' entry point in this version) extends the global `expect`
        // at import time — without this it throws before any test runs.
        globals: true,
    },
});
