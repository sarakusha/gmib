import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { node, channel, outDir } = require('../../scripts/build-profile.cjs');
const PACKAGE_ROOT = import.meta.dirname;
const APP_ROOT = path.resolve(PACKAGE_ROOT, '../..');

process.env.VITE_GMIB_CHANNEL = channel;
process.env.VITE_APP_NAME = process.env['npm_package_name'];
process.env.VITE_APP_VERSION = process.env['npm_package_version'];
process.env.VITE_DEBUG = `nibus:*,novastar:*,${process.env.VITE_APP_NAME}:*`;
process.env.VITE_PLAYER = process.env['PLAYER'];

// console.log('CWD', process.cwd(), path.resolve(PACKAGE_ROOT, '../..'));

/**
 * @type {import('vite').UserConfig}
 * @see https://vitejs.dev/config/
 */
const config = {
  mode: process.env['MODE'],
  root: PACKAGE_ROOT,
  envDir: APP_ROOT,
  resolve: {
    alias: {
      '/@common/': path.join(PACKAGE_ROOT, '../common') + '/',
    },
    conditions: ['node', 'require'],
    mainFields: ['main'],
  },
  ssr: {
    // noExternal: true
  },
  build: {
    ssr: true,
    sourcemap: process.env.MODE === 'development' ? 'inline' : false,
    target: `node${node}`,
    outDir,
    assetsDir: '.',
    minify: process.env.MODE !== 'development',
    lib: {
      entry: path.join(PACKAGE_ROOT, 'src/index.ts'),
      formats: ['cjs'],
    },
    rollupOptions: {
      external: [
        // '@nibus/core',
        // '@nibus/detection',
        // '@nibus/mibs',
        // '@nibus/service',
        // '@novastar/codec',
        // '@novastar/native',
        // '@novastar/net',
        // '@novastar/screen',
        // '@novastar/serial',
        // '@sarakusha/lzma',
      ],
      output: {
        entryFileNames: 'index.cjs',
      },
      plugins: [],
    },
    emptyOutDir: true,
  },
};

export default config;
