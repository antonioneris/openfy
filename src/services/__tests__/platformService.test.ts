const load = (userAgent: string, capacitor: string, electron = false) => {
  jest.resetModules();
  jest.doMock('@capacitor/core', () => ({
    Capacitor: { getPlatform: () => capacitor, isPluginAvailable: () => false },
    registerPlugin: () => ({}),
  }));
  jest.doMock('../online', () => ({ getOnlineServices: jest.fn() }));
  jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: electron ? { isElectron: true } : undefined });
  return jest.requireActual<typeof import('../platformService')>('../platformService');
};

afterEach(() => {
  jest.restoreAllMocks();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: undefined });
});

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15';

it.each([
  ['the iPhone app', IPHONE, 'ios', false, 'ios', true],
  ['the iPad app, which says it is a Mac', 'Mozilla/5.0 (Macintosh)', 'ios', false, 'ios', true],
  ['Safari on an iPhone', IPHONE, 'web', false, 'browser', false],
  ['the Android app', 'Mozilla/5.0 (Linux; Android 10)', 'android', false, 'android', true],
  ['the desktop app', 'Mozilla/5.0 (Macintosh) Electron', 'web', true, 'electron', false],
])('knows %s', (_, userAgent, capacitor, electron, platform, phone) => {
  const service = load(userAgent, capacitor, electron);
  expect(service.getPlatform()).toBe(platform);
  expect(service.isPhone()).toBe(phone);
  expect(service.isIos()).toBe(platform === 'ios');
});
