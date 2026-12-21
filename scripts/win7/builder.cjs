const { channel, outDir } = require('../build-profile.cjs');
const base = require('../../.electron-builder-light.config.js');

if (channel !== 'win7') throw new Error('Use pnpm run dist:win7');

const cache = 'dist/win7-cache';
const electronVersion = '44.12.2';
const usb = 'node_modules/usb/prebuilds/win32-x64';
const sqlite = 'node_modules/sqlite3/build/Release';

module.exports = {
  ...base,
  electronVersion,
  electronDist: `${cache}/electron-v${electronVersion}-win32-x64.zip`,
  // Keep the installed app's NSIS identity and shortcut names. Electron reads
  // the separate profile name from the embedded package.json.
  extraMetadata: { ...base.extraMetadata, productName: 'gmib-win7', gmibUpdateChannel: channel },
  publish: null,
  protocols: [],
  directories: { ...base.directories, output: 'dist/win7' },
  files: [
    // Keep packaged paths identical, without reading a previous main build.
    ...base.files.filter(file => file !== 'packages/**/dist/**'),
    ...['main', 'preload', 'renderer'].map(pkg => ({
      from: `packages/${pkg}/${outDir}`,
      to: `packages/${pkg}/dist`,
      filter: ['**/*', '!**/*.map'],
    })),
    `!${usb}/node.napi.node`,
    `!${sqlite}/node_sqlite3.node`,
    { from: `${cache}/usb`, to: usb, filter: ['node.napi.node'] },
    { from: `${cache}/build/Release`, to: sqlite, filter: ['node_sqlite3.node'] },
  ],
  asarUnpack: ['**/*.node'],
  win: {
    target: 'nsis',
    signExecutable: false,
    extraResources: [
      {
        from: `${cache}/media`,
        to: '.',
        filter: ['ffmpeg.exe', 'ffprobe.exe', 'LICENSE-FFmpeg.txt'],
      },
    ],
  },
  nsis: {
    artifactName: 'gmib-setup-${version}-win7-x64.exe',
    runAfterFinish: false,
    differentialPackage: false,
  },
};
