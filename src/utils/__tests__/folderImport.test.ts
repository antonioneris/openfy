import { pickMusicFolder } from '../folderImport';

const release = jest.fn();
jest.mock('@capacitor/core', () => ({ Capacitor: { convertFileSrc: (uri: string) => uri } }));
jest.mock('../../services/online/android', () => ({ hasNativePlugin: () => true }));
jest.mock('../../services/online/nativePlugin', () => ({
  OpenFyOnline: {
    pickFolder: async () => ({ folder: { name: 'Músicas', files: [{ fileId: 'a-0', name: 'a.mp3', folder: 'Disco', lastModified: 5 }] } }),
    readPickedFile: async () => ({ uri: 'file:///a.mp3', mimeType: 'audio/mpeg' }),
    releaseFolder: () => release(),
  },
}));

const answer = (status: number) => {
  globalThis.fetch = jest.fn(async () => ({ ok: status === 200, status, blob: async () => new Blob(['som']) })) as unknown as typeof fetch;
};
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

// Regression: on the iPhone, audio comes with status 0 and no song in the folder was imported.
it.each([200, 0])('reads a picked song answered with status %d', async status => {
  answer(status);
  const file = await (await pickMusicFolder())!.sources[0].load();
  expect(file).toMatchObject({ name: 'a.mp3', type: 'audio/mpeg', size: 3, lastModified: 5 });
});

it('refuses a song the app could not read', async () => {
  answer(404);
  await expect((await pickMusicFolder())!.sources[0].load()).rejects.toThrow('HTTP 404');
});
