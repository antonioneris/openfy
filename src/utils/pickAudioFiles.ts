/**
 * Opens the system file picker for individual files (used on Android).
 *
 * No `accept` and no `webkitdirectory`: the Android picker drops extensions it
 * has no MIME type for (.lrc) and has no folder mode. Nothing waits on the
 * picker, so cancelling it leaves the app as it was.
 */
export function pickAudioFiles(onPick: (files: File[]) => void): void {
  document.querySelector('input[data-openfy-picker]')?.remove();

  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.style.display = 'none';
  input.dataset.openfyPicker = '';
  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? []);
    input.remove();
    if (files.length > 0) onPick(files);
  });
  input.addEventListener('cancel', () => input.remove());
  document.body.appendChild(input);
  input.click();
}
