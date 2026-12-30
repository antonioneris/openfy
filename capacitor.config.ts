import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.openfy.player',
  appName: 'OpenFy',
  webDir: 'dist',
  ios: { backgroundColor: '#000000' },
  plugins: {
    SystemBars: {
      // DARK means light icons, for the app's always dark background.
      style: 'DARK'
    }
  }
};

export default config;
