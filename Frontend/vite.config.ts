import { defineConfig, UserConfig, PluginOption } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import path from 'path';

export default defineConfig(async (): Promise<UserConfig> => {
  const tailwindcss = await import('@tailwindcss/vite').then((m) => m.default);
  // ESM-only — must be dynamically imported inside the async config fn,
  // otherwise Vite's CJS plugin loader tries to require() it.
  const { visualizer } = await import('rollup-plugin-visualizer');

  return {
    plugins: [
      react(),
      tailwindcss(),
      process.env.ANALYZE ? visualizer({
        filename: 'dist/stats.html',
        gzipSize: true,
        brotliSize: true,
        template: 'treemap',
      }) as PluginOption : null,
      electron([
        {
          entry: 'electron/main.ts',
          vite: {
            build: {
              outDir: 'dist-electron',
              rollupOptions: {
                external: [
                  'electron',
                  'electron-updater',
                  '@prisma/client',
                  '.prisma/client',
                  '@prisma/adapter-better-sqlite3',
                  'better-sqlite3',
                  'axios',
                  'dotenv',
                  'zod',
                  'fuse.js',
                  'date-fns',
                  '@libsql/win32-x64-msvc',
                  '@libsql/*',
                  /^node:.*/
                ],
                onwarn(warning, defaultHandler) {
                  if (warning.message && warning.message.includes('Unknown input options: platform')) return;
                  defaultHandler(warning);
                }
              }
            }
          }
        },
        {
          entry: 'electron/preload.ts',
          vite: {
            build: {
              outDir: 'dist-electron',
              rollupOptions: {
                external: ['electron', /^node:.*/],
                onwarn(warning, defaultHandler) {
                  if (warning.message && warning.message.includes('Unknown input options: platform')) return;
                  defaultHandler(warning);
                }
              }
            }
          }
        }
      ])
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src')
      }
    },
    server: {
      port: 8080,
      strictPort: true
    },
    base: './',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      target: 'esnext',
    },
    logLevel: 'warn',
    clearScreen: false
  };
});