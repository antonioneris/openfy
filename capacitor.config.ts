import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.openfy.player',
  appName: 'OpenFy',
  webDir: 'dist',
  plugins: {
    SystemBars: {
      // DARK means light icons, for the app's always dark background.
      style: 'DARK'
    }
  }
};

export default config;
