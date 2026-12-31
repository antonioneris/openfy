/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import state from '../../utils/state.cjs';
import { writeWithFfmpeg } from '../../services/mediaTools.cjs';

describe('writeWithFfmpeg', () => {
  let folder: string;
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'openfy-ffmpeg-'));
    // Stands for ffmpeg: writes to the last argument and fails when told to.
    const fake = path.join(folder, 'ffmpeg');
    fs.writeFileSync(fake, `#!${process.execPath}
      require('fs').writeFileSync(process.argv.at(-1), 'new');
      process.exit(process.argv.includes('break') ? 1 : 0);`, { mode: 0o755 });
    state.localFfmpegPath = fake;
  });
  afterEach(() => { fs.rmSync(folder, { recursive: true, force: true }); });

  it('replaces a saved song only on success, leaving nothing behind', async () => {
    const song = path.join(folder, 'song.m4a');
    fs.writeFileSync(song, 'saved');
    await expect(writeWithFfmpeg(['break'], song)).rejects.toThrow();
    expect(fs.readFileSync(song, 'utf8')).toBe('saved');
    await writeWithFfmpeg([], song);
    expect(fs.readFileSync(song, 'utf8')).toBe('new');
    expect(fs.readdirSync(folder).sort()).toEqual(['ffmpeg', 'song.m4a']);
  });
});
