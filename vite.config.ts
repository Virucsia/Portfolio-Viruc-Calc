import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }

          // Inject built hashed JS/CSS assets into dist/sw.js PRECACHE_URLS
          const swPath = path.resolve(distDir, 'sw.js');
          if (fs.existsSync(distDir) && fs.existsSync(swPath)) {
            const collected: string[] = [];
            const walk = (dir: string, relBase: string) => {
              for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
                if (entry.isDirectory()) {
                  walk(full, rel);
                } else if (/\.(js|css|html|png|svg|json|ico|webp)$/i.test(entry.name) && entry.name !== 'sw.js') {
                  collected.push(`./${rel}`);
                }
              }
            };
            walk(distDir, '');
            const uniqueUrls = Array.from(new Set(['./', ...collected]));
            const swContent = fs.readFileSync(swPath, 'utf8');
            const updatedSw = swContent.replace(
              /const PRECACHE_URLS = \[[\s\S]*?\];/,
              `const PRECACHE_URLS = ${JSON.stringify(uniqueUrls, null, 2)};`
            );
            fs.writeFileSync(swPath, updatedSw, 'utf8');
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
