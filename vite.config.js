import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { version } from './package.json';

// Le build produit un unique dist/index.html, utilisable par double-clic.
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [viteSingleFile()],
  build: { chunkSizeWarningLimit: 2000 },
});
