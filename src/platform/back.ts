/**
 * Android's Back button or gesture. MainActivity calls `window.pulseBack` and leaves the app
 * unless it returns true. Returns a function that takes the handler away.
 */
export function onBack(handler: () => boolean): () => void {
  const target = window as Window & { pulseBack?: () => boolean }
  target.pulseBack = handler
  return () => delete target.pulseBack
}
