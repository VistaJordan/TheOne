import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The One — web dev server (5173), proxies /api → API (5174) so the browser
// only ever calls same-origin /api/* and no CORS is needed (SPRINT1-SPEC §5).
export default defineConfig({
  plugins: [react()],
  // The video converter starts its own worker by a path beside its file, which
  // the dev server's pre-bundling would move (lib/videoConvert.ts).
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg'] },
  server: {
    // host:true binds 0.0.0.0 so other devices on the LAN can open the app,
    // and it answers v4 and v6 alike (so http://127.0.0.1:5173 always works).
    // The API stays loopback-only — remote /api calls ride through this proxy.
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5174',
        changeOrigin: true,
      },
      // 0258 · where Claude and ChatGPT read how to sign in.
      '/.well-known/oauth-': { target: 'http://127.0.0.1:5174', changeOrigin: true },
    },
  },
});
