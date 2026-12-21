import { createRequire } from 'node:module';
import { join } from 'node:path';

// import external from '../../external';
// import { dependencies as external } from '../../package.json';

const require = createRequire(import.meta.url);
const { chrome, channel, outDir } = require('../../scripts/build-profile.cjs');
const PACKAGE_ROOT = import.meta.dirname;
const APP_ROOT = join(PACKAGE_ROOT, '../..');

process.env.VITE_GMIB_CHANNEL = channel;
process.env.VITE_APP_NAME = process.env['npm_package_name'];
process.env.VITE_APP_VERSION = process.env['npm_package_version'];
process.env.VITE_DEBUG = `nibus:*,novastar:*,${process.env.VITE_APP_NAME}:*`;

const LIB_NAME = process.env.LIB_NAME ?? 'gmib';

const lib = {
  gmib: 'gmib/index.ts',
  player: 'player/index.ts',
  remote: 'remote/index.ts',
};

const currentLib = lib[LIB_NAME];
if (!currentLib) {
  throw new Error(`LIB_NAME:${LIB_NAME} is not defined or is not valid`);
}
/**
 * @type {import('vite').UserConfig}
 * @see https://vitejs.dev/config/
 */
const config = {
  mode: process.env.MODE,
  root: PACKAGE_ROOT,
  envDir: APP_ROOT,
  resolve: {
    alias: {
      '/@renderer/': join(PACKAGE_ROOT, '../renderer/gmib') + '/',
      '/@player/': join(PACKAGE_ROOT, '../renderer/player') + '/',
      '/@common/': join(PACKAGE_ROOT, '../common') + '/',
    },
    conditions: ['node', 'require', 'default', 'browser'],
    mainFields: ['main'],
  },
  build: {
    ssr: true,
    sourcemap: false,
    target: `chrome${chrome}`,
    outDir,
    assetsDir: '.',
    minify: process.env.MODE !== 'development',
    lib: {
      fileName: LIB_NAME, // '[name]',
      entry: currentLib,
      // entry: {
      //   gmib: 'gmib/index.ts',
      //   player: 'player/index.ts',
      //   remote: 'remote/index.ts',
      // },
      formats: ['cjs'],
    },
    rollupOptions: {
      output: {
        entryFileNames: `${process.env.LIB_NAME}.cjs`,
      },
      plugins: [],
      // external,
      external: [
        // 'debug',
        'electron',
        // 'electron-log',
        'electron-devtools-installer',
        // '@serialport/bindings-cpp',
        // 'usb',
        // 'sqlite3',
        // '@nibus/detection',
        // '@nibus/core',
        // '@nibus/mibs', // @nibus/mibs - содержит assets с относительными путями!,
        // '@nibus/service',
        // ...Object.keys(dependencies),
        // ...builtinModules.flatMap(p => [p, `node:${p}`]),
      ],
    },
    // commonjsOptions: {
    //   include: [/ebml/], // Important!!! Error: 'default' is not exported by...
    // },
    emptyOutDir: channel !== 'main' && LIB_NAME === 'gmib',
  },
};

export default config;
