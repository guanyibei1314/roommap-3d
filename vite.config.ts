import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const EXTERNAL_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom/client',
  'three',
  'three/examples/jsm/controls/OrbitControls.js',
  'three/examples/jsm/exporters/GLTFExporter.js',
  'lucide-react',
  '@huggingface/transformers',
];

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8080',
    },
  },
  esbuild: {
    minifyIdentifiers: true,
    minifySyntax: true,
    minifyWhitespace: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {
      external: EXTERNAL_MODULES,
      output: {
        entryFileNames: 'assets/app-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          if (id.includes('/src/engine/visionAI')) return 'vision';
          if (id.includes('/src/engine/liveMapper')) return 'live-engine';
          if (id.includes('/src/engine/roomFitter')) return 'fitter';
          if (id.includes('/src/engine/demoRoom')) return 'demo';
          if (id.includes('/src/engine/')) return 'utils';
          if (id.includes('/src/components/furnitureModels')) return 'furniture';
          if (id.includes('/src/components/simRoomRenderer')) return 'sim-room';
          if (id.includes('/src/components/DualViewport3D')) return 'viewport';
          if (id.includes('/src/components/LiveScanView')) return 'live-ui';
          if (id.includes('/src/components/')) return 'modals';
        },
      },
    },
  },
});
