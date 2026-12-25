import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

const persistState = process.env.TRACKER_PERSIST_STATE;
const inspectorPort = process.env.TRACKER_INSPECTOR_PORT;

const cloudflareOptions: NonNullable<Parameters<typeof cloudflare>[0]> = {};
if (persistState) cloudflareOptions.persistState = { path: persistState };
if (inspectorPort === 'false') cloudflareOptions.inspectorPort = false;
else if (inspectorPort) cloudflareOptions.inspectorPort = Number(inspectorPort);

export default defineConfig({
  plugins: [cloudflare(cloudflareOptions), react()],
  build: {
    target: 'es2022',
  },
  server: {
    port: 5173,
    cors: false,
    watch: {
      ignored: ['**/.scratch/**', '**/dist/**', '**/.cloudflare/**'],
    },
  },
});
