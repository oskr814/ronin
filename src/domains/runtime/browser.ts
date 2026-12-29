import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { config } from '@platform/config/config.js';
import type { AppSession } from './app.js';
import type { Viewport } from './types.js';

// The browser side of running an app: how ronin opens Chromium, for what it
// looks at itself and for the smoke check. See docs/DESIGN.md §11.2.

export type ViewportName = 'desktop' | 'mobile';

// The full Chromium, headless too (#311): without the channel, headless
// Playwright takes its separate headless shell, which the image doesn't
// carry. The browser MCP uses the same one (run-browser.ts).
export function launch(args: string[] = []): Promise<Browser> {
  return chromium.launch({ channel: 'chromium', executablePath: config.chromiumPath, args });
}

export function contextOptions(viewport: Viewport) {
  return {
    viewport: { width: viewport.width, height: viewport.height },
    ...(viewport.isMobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}),
  };
}

export interface SmokeShot {
  viewport: ViewportName;
  path: string;
  url: string;
  consoleErrors: string[];
}

// The proof that the app opens: its page at each viewport — a screenshot
// and whatever the console complained about.
export async function smokeScreenshots(session: AppSession, outDir: string): Promise<SmokeShot[]> {
  await mkdir(outDir, { recursive: true });
  const browser = await launch();
  const shots: SmokeShot[] = [];
  try {
    for (const viewport of ['desktop', 'mobile'] as const) {
      const context = await browser.newContext(contextOptions(session.app.viewports[viewport]));
      const page = await context.newPage();
      const consoleErrors: string[] = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (error) => consoleErrors.push(error.message));
      await page.goto(session.baseUrl);
      await page.waitForLoadState('networkidle').catch(() => {});
      const path = join(outDir, `${viewport}.png`);
      await page.screenshot({ path, fullPage: true });
      shots.push({ viewport, path, url: page.url(), consoleErrors });
      await context.close();
    }

    return shots;
  } finally {
    await browser.close();
  }
}

// A self-contained HTML an agent drew (an "after" it couldn't make on
// the real app) as a PNG at the app's viewport. It only loads local files:
// whatever else it asks for is blocked.
export async function renderHtmlToPng(htmlPath: string, pngPath: string, viewport: Viewport): Promise<void> {
  const browser = await launch();
  try {
    // Not emulating a phone: a drawn page rarely has a viewport meta tag, and
    // a phone would lay it out 980px wide.
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: viewport.isMobile ? 2 : 1 });
    // The page itself and what it carries inline, nothing else: the HTML is
    // an agent's (a prototype's after), and this browser runs as ronin — another
    // file: URL would put a file the agent can't read into the image ronin
    // publishes (#257).
    const pageUrl = pathToFileURL(htmlPath).href;
    await context.route('**/*', (route) => {
      const url = route.request().url();
      return url === pageUrl || url.startsWith('data:') ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    await page.goto(pageUrl);
    await page.screenshot({ path: pngPath, fullPage: true });
  } finally {
    await browser.close();
  }
}
