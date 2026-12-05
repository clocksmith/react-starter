import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the built app can be served from any folder.
  base: './',
  plugins: [react()],
  build: { outDir: 'dist/web' },
});
