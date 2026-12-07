import type { BrowserContext, Page } from '@playwright/test'

/**
 * Records every request and WebSocket whose origin differs from the app's (SPEC NFR-1). Listens
 * on the context, not the page, so requests from workers and (in Chromium) the service worker are
 * included. Attach it before the first navigation.
 */
export function trackForeignRequests(
  context: BrowserContext,
  page: Page,
  appOrigin: string,
): string[] {
  const foreign: string[] = []
  context.on('request', (request) => {
    if (new URL(request.url()).origin !== appOrigin) foreign.push(request.url())
  })
  page.on('websocket', (socket) => foreign.push(socket.url()))
  return foreign
}

/** Resolves once the service worker is active, i.e. after its install step precached the app. */
export async function serviceWorkerReady(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
}
