// Captures the marketing screenshots from a running demo, entered through
// POST /api/demo/session. The pages are photographed without the demo bar, and
// otherwise as they are: no text, names or numbers are changed.
//
//   PLAYWRIGHT_CORE_PATH=/path/to/playwright-core node scripts/capture-marketing-screenshots.mjs
//
// APP_ORIGIN: address of the client. OUTPUT_DIR: save somewhere else, to look first.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');

const appOrigin = process.env.APP_ORIGIN || 'http://localhost:5173';
const outputDir = process.env.OUTPUT_DIR || path.resolve(import.meta.dirname, '..', 'client', 'src', 'assets', 'marketing');

const browser = await chromium.launch({ channel: 'chrome' });

// `role` is manager, recruiter or candidate.
async function enterDemo(role) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const response = await context.request.post(`${appOrigin}/api/demo/session`, { data: { role } });
  // The endpoint exists in demo mode only, so real data is never photographed.
  if (!response.ok()) throw new Error(`Could not enter the demo as ${role} (${response.status()}). Is the server running with DEMO_MODE=true?`);
  const { token, user } = await response.json();
  await context.addInitScript((session) => {
    localStorage.setItem('token', session.token);
    localStorage.setItem('user', JSON.stringify(session.user));
    // The bar belongs to the live demo, not to a picture of the product.
    document.addEventListener('DOMContentLoaded', () => {
      document.head.append(Object.assign(document.createElement('style'), { textContent: '.demo-bar { display: none !important; }' }));
    });
  }, { token, user });
  return context.newPage();
}

async function capture(page, filename, route, prepare) {
  await page.goto(`${appOrigin}${route}`);
  await page.locator('h1').first().waitFor();
  await page.waitForTimeout(3500);
  if (prepare) {
    await prepare(page);
    await page.waitForTimeout(1500);
  }
  // Chrome encodes WebP itself, which Playwright's screenshot() does not offer.
  const session = await page.context().newCDPSession(page);
  const { data } = await session.send('Page.captureScreenshot', { format: 'webp', quality: 88 });
  if (data.length < 80_000) throw new Error(`${filename} looks blank; nothing was saved for it.`);
  await fs.writeFile(path.join(outputDir, filename), Buffer.from(data, 'base64'));
  process.stdout.write(`Captured ${filename}\n`);
}

try {
  const manager = await enterDemo('manager');
  await capture(manager, 'hero-platform-overview.webp', '/admin');
  await capture(manager, 'hiring-pipeline.webp', '/admin/jobs');
  await capture(manager, 'staffing-workspace.webp', '/admin/client-tracker');
  // The payments job (DEMO_JOB_IDS.backend), best score first.
  await capture(manager, 'applicants-ranking.webp', '/admin/applicants?jobId=de300000-0000-4000-8000-000000000101', async (page) => {
    const ats = page.locator('th', { hasText: 'ATS' });
    await ats.click();
    await page.waitForTimeout(1500);
    if (!(await ats.innerText()).includes('↓')) await ats.click();
    await page.waitForTimeout(1000);
    await page.locator('tr', { hasText: '/100' }).first().waitFor();
  });
  await capture(manager, 'screening-evidence.webp', '/admin/applicants?jobId=de300000-0000-4000-8000-000000000101', async (page) => {
    await page.locator('tr', { hasText: 'Fatima Sheikh' }).getByText('Review', { exact: true }).click();
    await page.waitForTimeout(2500);
    await page.getByText('ATS & Screening').last().click();
    await page.waitForTimeout(1000);
    await page.getByText('ATS First Round Scores').evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 210));
  });
  const candidate = await enterDemo('candidate');
  await capture(candidate, 'candidate-experience.webp', '/candidate/dashboard');
} finally {
  await browser.close();
}
