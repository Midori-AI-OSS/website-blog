import { startRadioHealthMonitor } from './lib/radio/radioHealthManager';

/** Start background monitors once when this Next.js server process boots. */
export async function register(): Promise<void> {
  void startRadioHealthMonitor();
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startIdleImagePrewarm } = await import('./lib/content/imagePrewarm.server');
    startIdleImagePrewarm();
  }
}
