import { defineConfig } from 'vitest/config';
import { viteSingleFile } from 'vite-plugin-singlefile';

// ビルド結果は dist/index.html の1ファイルにまとまる（サーバー不要でダブルクリックで開ける）。
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  build: { target: 'es2022', chunkSizeWarningLimit: 4000, assetsInlineLimit: 100_000_000 },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
