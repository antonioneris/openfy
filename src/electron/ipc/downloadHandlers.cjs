const { ipcMain, app } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const plugins = require('../plugins/index.cjs');
const { downloadAudio } = require('../plugins/download.cjs');
const {
  getFfmpegExecutable,
  runFfmpeg,
  downloadImage,
  sanitizeFilename,
  parseVideoTitleAndArtist,
  fetchLrcLyrics
} = require('../services/mediaTools.cjs');
const {
  assertPathAllowed,
  assertTrustedSender,
  requireString
} = require('../utils/ipcSecurity.cjs');

function requireVideoId(value) {
  requireString(value, 'ID da música', 48);
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError('ID da música inválido.');
  return value;
}

/** Electron keeps only the message of an error, so the code goes in front of it. */
function coded(error) {
  const code = error.code === 'ENOSPC' ? 'NO_SPACE'
    : error instanceof TypeError ? 'INVALID_INPUT'
      : /^[A-Z_]+$/.test(error.code) && !/^E[A-Z]+$/.test(error.code) ? error.code : 'UNKNOWN';
  return new Error(`[${code}] ${error.message}`);
}

/** The song's audio as an m4a file in the temporary folder. */
async function downloadTempAudio({ videoId, title, artist, album, duration }) {
  requireVideoId(videoId);
  const folder = app.getPath('temp');
  const audio = await downloadAudio({
    id: videoId,
    folder,
    resolve: () => plugins.resolveAudio({ id: videoId, title, artist, album, duration })
  });
  if (audio.format === 'm4a') return audio.path;
  const target = path.join(folder, `temp_audio_${videoId}.m4a`);
  try {
    await runFfmpeg(['-y', '-i', audio.path, '-c:a', 'aac', '-b:a', '192k', '-vn', target]);
  } finally {
    await fs.promises.rm(audio.path, { force: true });
  }
  return target;
}

/** The path of the cover, or '' : a missing cover never stops a download. */
async function downloadTempCover(videoId, coverUrl) {
  requireVideoId(videoId);
  if (!coverUrl) return '';
  const tempCoverPath = path.join(app.getPath('temp'), `cover_${videoId}.jpg`);
  try {
    await downloadImage(coverUrl, tempCoverPath);
    return tempCoverPath;
  } catch (err) {
    console.warn('Failed to download cover art:', err.message);
    return '';
  }
}

async function packageAudio({ tempAudioPath, tempCoverPath, title, artist, album, genre, year, downloadDir, videoId }) {
  requireVideoId(videoId);
  tempAudioPath = assertPathAllowed(tempAudioPath);
  if (tempCoverPath) tempCoverPath = assertPathAllowed(tempCoverPath, ['.jpg', '.jpeg', '.png', '.webp']);
  downloadDir = assertPathAllowed(downloadDir);
  const parsed = parseVideoTitleAndArtist(title, artist);
  const cleanTitleStr = parsed.title;
  const cleanArtistStr = parsed.artist;

  const artistDir = path.join(downloadDir, sanitizeFilename(cleanArtistStr));
  const albumDir = path.join(artistDir, sanitizeFilename(album || 'Singles'));
  await fs.promises.mkdir(albumDir, { recursive: true });

  const cleanTitle = sanitizeFilename(cleanTitleStr);
  const finalFilePath = path.join(albumDir, `${cleanTitle} [${videoId}].m4a`);

  const metadataTitle = cleanTitleStr;
  const metadataArtist = cleanArtistStr;
  const metadataAlbum = album || 'Singles';
  const metadataGenre = genre || '';
  const metadataYear = year ? String(year) : '';

  const metadataArgs = [
    '-metadata', `title=${metadataTitle}`,
    '-metadata', `artist=${metadataArtist}`,
    '-metadata', `album=${metadataAlbum}`
  ];
  if (metadataGenre) metadataArgs.push('-metadata', `genre=${metadataGenre}`);
  if (metadataYear) metadataArgs.push('-metadata', `date=${metadataYear}`);

  let ffmpegArgs;
  if (tempCoverPath && fs.existsSync(tempCoverPath)) {
    ffmpegArgs = ['-y', '-i', tempAudioPath, '-i', tempCoverPath, '-map', '0:a', '-map', '1:v', '-c:a', 'copy', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', ...metadataArgs, finalFilePath];
  } else {
    ffmpegArgs = ['-y', '-i', tempAudioPath, '-c:a', 'copy', ...metadataArgs, finalFilePath];
  }

  await runFfmpeg(ffmpegArgs);
  return finalFilePath;
}

async function fetchSaveLyrics({ title, artist, album, duration, finalFilePath, videoId }) {
  requireVideoId(videoId);
  finalFilePath = assertPathAllowed(finalFilePath, ['.m4a', '.mp3', '.flac', '.ogg', '.wav', '.aac']);
  const finalLrcPath = finalFilePath.substring(0, finalFilePath.lastIndexOf('.')) + '.lrc';
  let lrcContent = '';
  try {
    const lyricsData = await fetchLrcLyrics(title, artist, album, duration);
    if (lyricsData) {
      if (lyricsData.syncedLyrics) {
        lrcContent = lyricsData.syncedLyrics;
        await fs.promises.writeFile(finalLrcPath, lyricsData.syncedLyrics, 'utf8');
      } else if (lyricsData.plainLyrics) {
        lrcContent = lyricsData.plainLyrics;
        await fs.promises.writeFile(finalLrcPath, lyricsData.plainLyrics, 'utf8');
      }
    }
  } catch (lrcErr) {
    console.warn('Failed to fetch/save lyrics:', lrcErr);
  }
  return { lrcContent, hasLrc: !!lrcContent };
}

async function downloadSong({ id, title, artist, album, coverUrl, duration, downloadDir, genre, year }) {
  requireVideoId(id);
  downloadDir = assertPathAllowed(downloadDir);
  let tempAudioPath = '';
  let tempCoverPath = '';
  try {
    tempAudioPath = await downloadTempAudio({ videoId: id, title, artist, album, duration });
    tempCoverPath = await downloadTempCover(id, coverUrl);
    const filepath = await packageAudio({ tempAudioPath, tempCoverPath, title, artist, album, genre, year, downloadDir, videoId: id });
    const { lrcContent, hasLrc } = await fetchSaveLyrics({ title, artist, album, duration, finalFilePath: filepath, videoId: id });
    return { status: 'success', filepath, lrcContent: lrcContent || undefined, hasLrc };
  } finally {
    if (tempAudioPath) await fs.promises.rm(tempAudioPath, { force: true });
    if (tempCoverPath) await fs.promises.rm(tempCoverPath, { force: true });
  }
}

function registerDownloadHandlers() {
  const secureHandle = (channel, handler) => ipcMain.handle(channel, (event, ...args) => {
    assertTrustedSender(event);
    return handler(event, ...args);
  });
  const codedHandle = (channel, run) => secureHandle(channel, async (event, options) => {
    try {
      return await run(options);
    } catch (err) {
      console.error(`[Download] ${channel}:`, err.message);
      throw coded(err);
    }
  });

  codedHandle('download-song', downloadSong);
  codedHandle('download-temp-audio', downloadTempAudio);
  secureHandle('download-temp-cover', (event, { videoId, coverUrl }) => downloadTempCover(videoId, coverUrl));
  secureHandle('download-package-audio', (event, options) => packageAudio(options));
  secureHandle('download-fetch-save-lyrics', (event, options) => fetchSaveLyrics(options));

  secureHandle('download-cleanup-temp-files', async (event, { tempAudioPath, tempCoverPath }) => {
    tempAudioPath = assertPathAllowed(tempAudioPath);
    if (tempCoverPath) tempCoverPath = assertPathAllowed(tempCoverPath);
    try {
      if (tempAudioPath && fs.existsSync(tempAudioPath)) {
        fs.unlinkSync(tempAudioPath);
      }
      if (tempCoverPath && fs.existsSync(tempCoverPath)) {
        fs.unlinkSync(tempCoverPath);
      }
      return true;
    } catch (err) {
      console.error('Failed to cleanup temp files:', err);
      return false;
    }
  });

  secureHandle('update-track-metadata', async (event, { filePath, metadata, coverArt }) => {
    filePath = assertPathAllowed(filePath, ['.m4a', '.mp3', '.flac', '.ogg', '.wav', '.aac']);
    try {
      if (!filePath || typeof filePath !== 'string' || !fs.existsSync(filePath)) {
        throw new Error('Arquivo não encontrado');
      }

      const ext = path.extname(filePath).toLowerCase();
      const allowedExts = ['.mp3', '.m4a', '.flac', '.ogg', '.wma', '.wav', '.aac', '.opus'];
      if (!allowedExts.includes(ext)) {
        throw new Error('Tipo de arquivo não suportado para edição de metadados');
      }

      const resolvedPath = path.resolve(filePath);
      const stats = await fs.promises.stat(resolvedPath);
      if (!stats.isFile()) {
        throw new Error('Caminho não é um arquivo');
      }

      const ffmpegBin = getFfmpegExecutable();
      const metadataTitle = String(metadata.title || '');
      const metadataArtist = String(metadata.artist || '');
      const metadataAlbum = String(metadata.album || '');
      const metadataGenre = String(metadata.genre || '');
      const metadataYear = metadata.year ? String(metadata.year) : '';
      const metadataTrack = metadata.trackNumber ? String(metadata.trackNumber) : '';

      const tempOutputPath = `${resolvedPath}.tmp${ext}`;
      let tempCoverPath = null;

      const baseArgs = [
        '-y',
        '-i', resolvedPath
      ];

      const metadataArgs = [
        '-metadata', `title=${metadataTitle}`,
        '-metadata', `artist=${metadataArtist}`,
        '-metadata', `album=${metadataAlbum}`
      ];
      if (metadataGenre) metadataArgs.push('-metadata', `genre=${metadataGenre}`);
      if (metadataYear) metadataArgs.push('-metadata', `date=${metadataYear}`);
      if (metadataTrack) metadataArgs.push('-metadata', `track=${metadataTrack}`);

      let args = [];

      if (coverArt) {
        const coverBuffer = Buffer.from(coverArt.split(',')[1] || '', 'base64');
        tempCoverPath = path.join(app.getPath('temp'), `metadata_cover_${Date.now()}.jpg`);
        await fs.promises.writeFile(tempCoverPath, coverBuffer);
        args = [
          ...baseArgs,
          '-i', tempCoverPath,
          '-map', '0:a',
          '-map', '1:v',
          '-c:a', 'copy',
          '-c:v', 'mjpeg',
          '-disposition:v', 'attached_pic',
          ...metadataArgs,
          tempOutputPath
        ];
      } else {
        args = [
          ...baseArgs,
          '-c', 'copy',
          ...metadataArgs,
          tempOutputPath
        ];
      }

      await new Promise((resolve, reject) => {
        execFile(ffmpegBin, args, (err, stdout, stderr) => {
          if (err) {
            console.error('ffmpeg metadata update error:', stderr);
            reject(err);
          } else {
            resolve(stdout);
          }
        });
      });

      if (tempCoverPath) {
        await fs.promises.unlink(tempCoverPath).catch(() => {});
      }

      await fs.promises.rename(tempOutputPath, resolvedPath);
      return { success: true };
    } catch (err) {
      console.error('Failed to update track metadata:', err);
      return { success: false, error: err.message };
    }
  });

  secureHandle('update-playlist-metadata', async (event, { playlistId, metadata }) => {
    return { success: true, playlistId, metadata };
  });
}

module.exports = registerDownloadHandlers;
