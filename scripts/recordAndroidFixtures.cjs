#!/usr/bin/env node
/**
 * Records the anonymous YouTube responses used by the Android unit tests
 * (android/app/src/test/resources/fixtures). Three requests, no login, no cookies.
 *
 * The repository is public, so nothing is copied as received: each fixture is
 * rebuilt from a short list of fields. Stream URLs (they carry the IP address),
 * visitorData, tracking parameters and continuation tokens never reach the disk.
 *
 * Usage: node scripts/recordAndroidFixtures.cjs ["search terms"]
 */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'android', 'app', 'src', 'test', 'resources', 'fixtures');
const QUERY = process.argv[2] || 'Kevin MacLeod Monkeys Spinning Monkeys';

// Same values as ClientsConstants.java at the pinned NewPipeExtractor tag (v0.27.2).
const VISIONOS = { name: 'VISIONOS', version: '1.04', model: 'RealityDevice17,1', os: '26.6.0.23O770', ua: '26_6_0' };
const REMIX_VERSION = '1.20260804.16.00';
const VISIONOS_UA = `com.google.visionos.youtube/${VISIONOS.version}(${VISIONOS.model}; U; CPU visionOS ${VISIONOS.ua} like Mac OS X; BR)`;

async function post(url, headers, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  if (response.status === 429 || /confirm you.{0,3}re not a bot/i.test(text)) {
    throw new Error(`YouTube pediu verificação anti-robô (HTTP ${response.status}). Parando.`);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return JSON.parse(text);
}

const pick = (object, keys) => Object.fromEntries(
  keys.filter((key) => object && object[key] !== undefined).map((key) => [key, object[key]])
);
const thumbnails = (list) => (list || []).map((item) => ({
  url: String(item.url).split('?')[0],
  width: item.width,
  height: item.height
}));

function cleanRun(run) {
  const browseId = run.navigationEndpoint?.browseEndpoint?.browseId;
  return browseId
    ? { text: run.text, navigationEndpoint: { browseEndpoint: { browseId } } }
    : { text: run.text };
}

function cleanSearchItem(item) {
  const renderer = item.musicResponsiveListItemRenderer;
  return {
    musicResponsiveListItemRenderer: {
      thumbnail: {
        musicThumbnailRenderer: {
          thumbnail: { thumbnails: thumbnails(renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails) }
        }
      },
      flexColumns: renderer.flexColumns.slice(0, 2).map((column) => ({
        musicResponsiveListItemFlexColumnRenderer: {
          text: { runs: (column.musicResponsiveListItemFlexColumnRenderer.text.runs || []).map(cleanRun) }
        }
      })),
      playlistItemData: { videoId: renderer.playlistItemData?.videoId }
    }
  };
}

function searchFixture(raw) {
  const contents = raw.contents.tabbedSearchResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents;
  const shelf = contents.find((content) => content.musicShelfRenderer).musicShelfRenderer;
  return {
    contents: {
      tabbedSearchResultsRenderer: {
        tabs: [{
          tabRenderer: {
            content: {
              sectionListRenderer: {
                contents: [{
                  musicShelfRenderer: {
                    contents: shelf.contents.filter((item) => item.musicResponsiveListItemRenderer).slice(0, 3).map(cleanSearchItem)
                  }
                }]
              }
            }
          }
        }]
      }
    }
  };
}

const FAKE_STREAM = 'https://rr1---sn-fixture.googlevideo.com/videoplayback';

function playerFixture(raw) {
  const audio = (raw.streamingData?.adaptiveFormats || []).filter((format) => format.mimeType.startsWith('audio/'));
  return {
    playabilityStatus: { status: raw.playabilityStatus.status },
    videoDetails: {
      ...pick(raw.videoDetails, ['videoId', 'title', 'lengthSeconds', 'author']),
      thumbnail: { thumbnails: thumbnails(raw.videoDetails.thumbnail?.thumbnails) }
    },
    streamingData: {
      adaptiveFormats: audio.map((format) => ({
        ...pick(format, ['itag', 'mimeType', 'bitrate', 'initRange', 'indexRange', 'lastModified', 'contentLength',
          'quality', 'audioQuality', 'approxDurationMs', 'audioSampleRate', 'audioChannels', 'isDrc', 'xtags']),
        ...(format.audioTrack ? { audioTrack: pick(format.audioTrack, ['id', 'displayName', 'isAutoDubbed']) } : {}),
        url: `${FAKE_STREAM}?itag=${format.itag}&c=VISIONOS`
      }))
    }
  };
}

/** Facts about the real URLs, printed and not stored. */
function describe(raw) {
  for (const format of raw.streamingData?.adaptiveFormats || []) {
    if (!format.mimeType.startsWith('audio/')) continue;
    const params = format.url ? new URL(format.url).searchParams : null;
    console.log(`itag ${format.itag} ${format.mimeType.split(';')[0]} bytes=${format.contentLength} ` +
      `plainUrl=${Boolean(params)} n=${Boolean(params?.has('n'))} cipher=${Boolean(format.signatureCipher)}`);
  }
}

const FORBIDDEN = [
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/, // IPv4
  /(?:[0-9a-f]{1,4}:){4,}[0-9a-f]{0,4}/i, // IPv6
  /%3A[0-9a-f]{1,4}%3A/i,
  /visitorData/i,
  /trackingParams|clickTracking|serviceTracking|loggingContext/i,
  /[?&](?:ip|ei|sig|signature|lsig|pot|expire)=/i,
  /signatureCipher|continuation/i,
  /videoplayback\?(?!itag=\d+&c=VISIONOS")/
];

function write(name, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const hit = FORBIDDEN.find((pattern) => pattern.test(text));
  if (hit) throw new Error(`${name}: conteúdo proibido (${hit}). Nada foi gravado.`);
  fs.writeFileSync(path.join(OUT, name), text);
  console.log(`gravado ${name}: ${text.length} bytes, varredura sem ocorrências`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const context = (client) => ({ context: { client, request: { internalExperimentFlags: [], useSsl: true }, user: { lockedSafetyMode: false } } });

  const search = await post('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
    Origin: 'https://music.youtube.com',
    Referer: 'https://music.youtube.com',
    'X-YouTube-Client-Name': '67',
    'X-YouTube-Client-Version': REMIX_VERSION
  }, {
    ...context({ clientName: 'WEB_REMIX', clientVersion: REMIX_VERSION, hl: 'en-GB', gl: 'BR', platform: 'DESKTOP', utcOffsetMinutes: 0 }),
    query: QUERY,
    params: decodeURIComponent('Eg-KAQwIARAAGAAgACgAMABqChAEEAUQAxAKEAk%3D')
  });
  const fixture = searchFixture(search);
  const videoId = fixture.contents.tabbedSearchResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer
    .contents[0].musicShelfRenderer.contents[0].musicResponsiveListItemRenderer.playlistItemData.videoId;

  const client = {
    clientName: VISIONOS.name, clientVersion: VISIONOS.version, clientScreen: 'WATCH', platform: 'MOBILE',
    deviceMake: 'Apple', deviceModel: VISIONOS.model, osName: 'visionOS', osVersion: VISIONOS.os,
    hl: 'pt-BR', gl: 'BR', utcOffsetMinutes: 0
  };
  const headers = { 'User-Agent': VISIONOS_UA, 'X-Goog-Api-Format-Version': '2' };
  const visitor = await post('https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false', headers, context(client));
  const player = await post(`https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false&id=${videoId}`, headers, {
    ...context({ ...client, visitorData: visitor.responseContext.visitorData }),
    videoId, contentCheckOk: true, racyCheckOk: true
  });
  if (player.playabilityStatus.status !== 'OK') {
    throw new Error(`Player respondeu ${player.playabilityStatus.status}: ${player.playabilityStatus.reason}`);
  }
  describe(player);

  write('search_songs.json', fixture);
  write('player_visionos.json', playerFixture(player));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
