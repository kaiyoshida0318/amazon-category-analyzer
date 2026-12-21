import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { viteSingleFile } from 'vite-plugin-singlefile';

// ビルド結果は dist/index.html の1ファイルにまとまる（サーバー不要でダブルクリックで開ける）。
// 画面左上に出すバージョン。package.json の version をそのまま使う（更新手順は CLAUDE.md）。
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
  },
  base: './',
  plugins: [viteSingleFile()],
  build: { target: 'es2022', chunkSizeWarningLimit: 4000, assetsInlineLimit: 100_000_000 },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
