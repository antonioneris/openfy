import type { ActiveView } from '../../shared/types';

export function handleBack(view: ActiveView, closeOverlay: () => boolean, goBack: () => void, minimize: () => void) {
  if (closeOverlay()) return;
  if (view === 'home') minimize();
  else goBack();
}

export function closeOverlay(): boolean {
  const overlays = document.querySelectorAll<HTMLElement>('.system-modal-overlay');
  const overlay = overlays[overlays.length - 1];
  if (overlay) {
    overlay.click();
    return true;
  }
  const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
  if (dialog) {
    if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
    return true;
  }
  const menu = document.querySelector<HTMLElement>('[role="menu"], .add-playlist-dropdown, [class*="libraryPlusDropdown"], [class*="createDropdown"]');
  if (!menu) return false;
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  return true;
}
