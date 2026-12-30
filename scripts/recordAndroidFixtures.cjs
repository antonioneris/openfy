#!/usr/bin/env node
/**
 * Records the anonymous YouTube responses used by the Android unit tests
 * (android/app/src/test/resources/fixtures). A few requests, no login, no cookies.
 *
 * The repository is public, so nothing is copied as received: each fixture is
 * rebuilt from a short list of fields. Stream URLs (they carry the IP address),
 * visitorData, tracking parameters and continuation tokens never reach the disk.
 *
 * Usage: node scripts/recordAndroidFixtures.cjs [songs|catalog|album]
 *   songs    search_songs.json and player_visionos.json
 *   catalog  artist, album and playlist searches and one artist channel
 *   album    the two answers that list the tracks of one album of the same artist
 */
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'android', 'app', 'src', 'test', 'resources', 'fixtures');
const QUERY = 'Kevin MacLeod Monkeys Spinning Monkeys';
const ARTIST = 'Kevin MacLeod';
const ARTIST_ID = 'UCBqb0wSlWVFBnSuTI3Tcxig';
const WEB_VERSION = '2.20260804.00.00';
const SEARCH_PARAMS = {
  songs: 'Eg-KAQwIARAAGAAgACgAMABqChAEEAUQAxAKEAk%3D',
  albums: 'Eg-KAQwIABAAGAEgACgAMABqChAEEAUQAxAKEAk%3D',
  playlists: 'Eg-KAQwIABAAGAAgACgBMABqChAEEAUQAxAKEAk%3D',
  artists: 'Eg-KAQwIABAAGAAgASgAMABqChAEEAUQAxAKEAk%3D'
};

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

/** Artists, albums and playlists: the fields the extractor reads, at the same positions. */
function cleanListItem(renderer, index, kind) {
  const columns = renderer.flexColumns.slice(0, 2).map((column) => ({
    musicResponsiveListItemFlexColumnRenderer: {
      text: { runs: (column.musicResponsiveListItemFlexColumnRenderer.text.runs || []).map(cleanRun) }
    }
  }));
  const item = {
    thumbnail: {
      musicThumbnailRenderer: {
        thumbnail: { thumbnails: thumbnails(renderer.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails) }
      }
    },
    flexColumns: columns
  };
  const browse = renderer.navigationEndpoint?.browseEndpoint?.browseId;
  if (browse) item.navigationEndpoint = { browseEndpoint: { browseId: browse } };
  if (kind === 'artists') return { musicResponsiveListItemRenderer: item };

  const menu = (renderer.menu?.menuRenderer.items || []).map((entry) => {
    const toggle = entry.toggleMenuServiceItemRenderer?.toggledServiceEndpoint?.likeEndpoint?.target?.playlistId;
    if (toggle) {
      return { toggleMenuServiceItemRenderer: { toggledServiceEndpoint: { likeEndpoint: { target: { playlistId: toggle } } } } };
    }
    const navigation = entry.menuNavigationItemRenderer;
    if (navigation?.icon.iconType === 'ARTIST') {
      return {
        menuNavigationItemRenderer: {
          icon: { iconType: 'ARTIST' },
          navigationEndpoint: { browseEndpoint: { browseId: navigation.navigationEndpoint.browseEndpoint.browseId } }
        }
      };
    }
    return {};
  });
  item.menu = { menuRenderer: { items: menu } };

  if (kind === 'playlists') {
    // Other people's playlists: their names and channels are replaced.
    const fake = `PLfixture${index}0000000000000000`;
    const runs = columns[1].musicResponsiveListItemFlexColumnRenderer.text.runs;
    runs[0] = { text: `Dono ${index + 1}`, navigationEndpoint: { browseEndpoint: { browseId: `UCfixtureOwner00000000${index}x` } } };
    columns[0].musicResponsiveListItemFlexColumnRenderer.text.runs = [{ text: `Lista ${index + 1}` }];
    delete item.navigationEndpoint;
    for (const entry of menu) {
      if (entry.toggleMenuServiceItemRenderer) {
        entry.toggleMenuServiceItemRenderer.toggledServiceEndpoint.likeEndpoint.target.playlistId = fake;
      }
    }
    item.thumbnail.musicThumbnailRenderer.thumbnail.thumbnails =
      [192, 576].map((size) => ({ url: `https://yt3.googleusercontent.com/fixture-${index}=s${size}`, width: size, height: size }));
  }
  return { musicResponsiveListItemRenderer: item };
}

function shelf(raw) {
  const contents = raw.contents.tabbedSearchResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents;
  return contents.find((content) => content.musicShelfRenderer).musicShelfRenderer.contents
    .filter((item) => item.musicResponsiveListItemRenderer);
}

const listFixture = (items) => ({
  contents: {
    tabbedSearchResultsRenderer: {
      tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicShelfRenderer: { contents: items } }] } } } }]
    }
  }
});

function channelFixture(raw) {
  const page = raw.header.pageHeaderRenderer;
  const sources = page.content.pageHeaderViewModel.image.decoratedAvatarViewModel.avatar.avatarViewModel.image.sources;
  return {
    header: {
      pageHeaderRenderer: {
        pageTitle: page.pageTitle,
        content: {
          pageHeaderViewModel: {
            image: { decoratedAvatarViewModel: { avatar: { avatarViewModel: { image: { sources: thumbnails(sources) } } } } }
          }
        }
      }
    },
    metadata: { channelMetadataRenderer: pick(raw.metadata.channelMetadataRenderer, ['title', 'externalId']) },
    contents: { twoColumnBrowseResultsRenderer: { tabs: [] } }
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
  /signatureCipher/i,
  /continuation(?!Items)|"token"/i,
  /videoplayback\?(?!itag=\d+&c=VISIONOS")/
];

function write(name, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const hit = FORBIDDEN.find((pattern) => pattern.test(text));
  if (hit) throw new Error(`${name}: conteúdo proibido (${hit}). Nada foi gravado.`);
  fs.writeFileSync(path.join(OUT, name), text);
  console.log(`gravado ${name}: ${text.length} bytes, varredura sem ocorrências`);
}

const context = (client) => ({ context: { client, request: { internalExperimentFlags: [], useSsl: true }, user: { lockedSafetyMode: false } } });

function search(query, kind) {
  return post('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', {
    Origin: 'https://music.youtube.com',
    Referer: 'https://music.youtube.com',
    'X-YouTube-Client-Name': '67',
    'X-YouTube-Client-Version': REMIX_VERSION
  }, {
    ...context({ clientName: 'WEB_REMIX', clientVersion: REMIX_VERSION, hl: 'en-GB', gl: 'BR', platform: 'DESKTOP', utcOffsetMinutes: 0 }),
    query,
    params: decodeURIComponent(SEARCH_PARAMS[kind])
  });
}

async function recordCatalog() {
  for (const kind of ['artists', 'albums', 'playlists']) {
    const items = shelf(await search(ARTIST, kind)).slice(0, 4);
    write(`search_${kind}.json`, listFixture(items.map((item, index) => cleanListItem(item.musicResponsiveListItemRenderer, index, kind))));
  }
  const channel = await post('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
    Origin: 'https://www.youtube.com',
    Referer: 'https://www.youtube.com',
    'X-YouTube-Client-Name': '1',
    'X-YouTube-Client-Version': WEB_VERSION
  }, {
    ...context({ clientName: 'WEB', clientVersion: WEB_VERSION, hl: 'en-GB', gl: 'BR', platform: 'DESKTOP', utcOffsetMinutes: 0 }),
    browseId: ARTIST_ID,
    params: decodeURIComponent('EgZ2aWRlb3PyBgQKAjoA')
  });
  write('channel_artist.json', channelFixture(channel));
}

async function recordSongs() {
  const fixture = searchFixture(await search(QUERY, 'songs'));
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

/** Protocol buffer field holding bytes, for the continuation that asks for the first page. */
function field(number, value) {
  const varint = (n) => {
    const out = [];
    let rest = n;
    do {
      const low = rest % 128;
      rest = Math.floor(rest / 128);
      out.push(rest ? low | 128 : low);
    } while (rest);
    return Buffer.from(out);
  };
  return Buffer.concat([varint(number * 8 + 2), varint(value.length), Buffer.from(value)]);
}

/** As YoutubePlaylistExtractor builds it at the pinned tag. */
function firstPageToken(playlistId) {
  const parameters = Buffer.concat([
    field(2, `VL${playlistId}`), field(3, 'CADCBgIIAA%3D%3D'), field(35, playlistId)
  ]);
  return encodeURIComponent(field(80226972, parameters).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'));
}

const browse = (body) => post('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
  Origin: 'https://www.youtube.com',
  Referer: 'https://www.youtube.com',
  'X-YouTube-Client-Name': '1',
  'X-YouTube-Client-Version': WEB_VERSION
}, {
  ...context({ clientName: 'WEB', clientVersion: WEB_VERSION, hl: 'en-GB', gl: 'BR', platform: 'DESKTOP', utcOffsetMinutes: 0 }),
  ...body
});

const channelRef = (id) => (id ? { browseEndpoint: { browseId: id } } : undefined);

function cleanLockup({ lockupViewModel: item }) {
  const metadata = item.metadata.lockupMetadataViewModel;
  const owner = metadata.image?.decoratedAvatarViewModel?.rendererContext?.commandContext?.onTap?.innertubeCommand;
  const overlays = item.contentImage.thumbnailViewModel.overlays || [];
  return {
    lockupViewModel: {
      contentImage: {
        thumbnailViewModel: {
          image: { sources: thumbnails(item.contentImage.thumbnailViewModel.image.sources) },
          overlays: overlays.filter((overlay) => overlay.thumbnailBottomOverlayViewModel).map((overlay) => ({
            thumbnailBottomOverlayViewModel: {
              badges: overlay.thumbnailBottomOverlayViewModel.badges.map((badge) => ({
                thumbnailBadgeViewModel: pick(badge.thumbnailBadgeViewModel, ['text', 'badgeStyle'])
              }))
            }
          }))
        }
      },
      metadata: {
        lockupMetadataViewModel: {
          title: { content: metadata.title.content },
          image: {
            decoratedAvatarViewModel: {
              rendererContext: {
                commandContext: { onTap: { innertubeCommand: channelRef(owner?.browseEndpoint?.browseId) || {} } }
              }
            }
          },
          metadata: {
            contentMetadataViewModel: {
              metadataRows: metadata.metadata.contentMetadataViewModel.metadataRows.map((row) => ({
                metadataParts: (row.metadataParts || []).map((part) => ({ text: { content: part.text?.content } }))
              }))
            }
          }
        }
      },
      contentId: item.contentId,
      contentType: item.contentType
    }
  };
}

async function recordAlbum() {
  // The first album of the artist search recorded above.
  const found = JSON.stringify(shelf(await search(ARTIST, 'albums'))[0]).match(/OLAK5uy_[\w-]+/);
  if (!found) throw new Error('Nenhum álbum na busca.');
  const playlistId = found[0];

  const meta = await browse({ browseId: `VL${playlistId}`, params: 'wgYCCAA%3D' });
  const primary = meta.sidebar.playlistSidebarRenderer.items
    .find((item) => item.playlistSidebarPrimaryInfoRenderer).playlistSidebarPrimaryInfoRenderer;
  const micro = meta.microformat.microformatDataRenderer;
  write('album_meta.json', {
    header: { playlistHeaderRenderer: { playlistId } },
    sidebar: {
      playlistSidebarRenderer: {
        items: [{
          playlistSidebarPrimaryInfoRenderer: {
            title: { runs: primary.title.runs.map((run) => ({ text: run.text })) },
            stats: primary.stats.map((stat) => ({
              ...(stat.runs ? { runs: stat.runs.map((run) => ({ text: run.text })) } : { simpleText: stat.simpleText })
            }))
          }
        }]
      }
    },
    microformat: { microformatDataRenderer: { title: micro.title, thumbnail: { thumbnails: thumbnails(micro.thumbnail.thumbnails) } } }
  });

  const page = await browse({ continuation: firstPageToken(playlistId) });
  const action = page.onResponseReceivedActions[0];
  const items = (action.appendContinuationItemsAction || action.reloadContinuationItemsCommand).continuationItems;
  const unknown = items.filter((item) => !item.lockupViewModel).map((item) => Object.keys(item)[0]);
  if (unknown.length) console.log(`itens de outro tipo, não gravados: ${unknown.join(', ')}`);
  write('album_page.json', {
    onResponseReceivedActions: [{
      appendContinuationItemsAction: { continuationItems: items.filter((item) => item.lockupViewModel).map(cleanLockup) }
    }]
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const what = process.argv[2];
  if (!what || what === 'songs') await recordSongs();
  if (!what || what === 'catalog') await recordCatalog();
  if (!what || what === 'album') await recordAlbum();
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
