import { isAndroid, isElectron, isIos } from './services/platformService';

// Filled in by vite.config.ts from package.json and CHANGELOG.md.
declare const __APP_INFO__: { version: string; notes: string[] } | undefined;

const info = typeof __APP_INFO__ === 'undefined' ? { version: '', notes: [] } : __APP_INFO__!;

export const appVersion = info.version;
export const releaseNotes = info.notes;

export function platformName(): string {
  if (isAndroid()) return 'Android';
  if (isIos()) return 'iPhone';
  if (!isElectron()) return 'Navegador';
  const agent = navigator.userAgent;
  return agent.includes('Mac') ? 'macOS' : agent.includes('Windows') ? 'Windows' : 'Linux';
}
