import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { CROSS_ORIGIN_ISOLATION_HEADERS } from './shared/modelFiles.js';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    headers: CROSS_ORIGIN_ISOLATION_HEADERS,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/hf': 'http://127.0.0.1:8080',
    },
  },
  esbuild: {
    minifyIdentifiers: true,
    minifySyntax: true,
    minifyWhitespace: true,
  },
  worker: {
    format: 'es',
    rollupOptions: { output: { entryFileNames: 'assets/[name]-[hash].js' } },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {

      output: {
        entryFileNames: 'assets/app-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          // Serve the boot path locally, including on networks where esm.sh is unreachable.
          if (id.includes('/node_modules/three/build/')) return 'three';
          if (id.includes('/node_modules/react') || id.includes('/node_modules/scheduler/')) return 'react';
          if (id.includes('/src/engine/videoExtractor')) return 'video';
          if (id.includes('/src/engine/liveMapper')) return 'live-engine';
          if (id.includes('/src/engine/demoRoom')) return 'demo';
          if (/\/(?:src\/engine|shared)\//.test(id)) return 'engine';
          if (id.includes('/src/components/furnitureModels') || id.includes('/src/spatial/scene.')) return 'furniture';
          if (id.includes('/src/components/simRoomRenderer')) return 'sim-room';
          if (id.includes('/src/components/DualViewport3D')) return 'viewport';
          if (id.includes('/src/components/LiveScanView')) return 'live-ui';
          if (id.includes('/src/components/')) return 'modals';
        },
      },
    },
  },
});
