import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.smteam.aimusic',
  appName: 'SM AI MUSIC',
  webDir: 'www',
  server: {
    url: 'https://sm-ai-music.onrender.com',
    cleartext: false,
    androidScheme: 'https'
  },
  android: {
    allowMixedContent: false
  }
};

export default config;
