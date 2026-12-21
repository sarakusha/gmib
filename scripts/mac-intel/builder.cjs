const { channel } = require('../build-profile.cjs');
const base = require('../../.electron-builder-light.config.js');

if (channel !== 'mac-intel') throw new Error('Use pnpm run dist:mac-intel');

const cache = 'dist/mac-intel-cache';
const sqlite = 'node_modules/sqlite3/build/Release';

module.exports = {
  ...base,
  extraMetadata: { ...base.extraMetadata, gmibUpdateChannel: channel },
  publish: null,
  directories: { ...base.directories, output: 'dist/mac-intel' },
  files: [
    ...require('../legacy-files.cjs'),
    // The signing host can be Apple Silicon. Keep its local sqlite3 untouched.
    `!${sqlite}/node_sqlite3.node`,
    { from: `${cache}/build/Release`, to: sqlite, filter: ['node_sqlite3.node'] },
  ],
  asarUnpack: ['**/*.node'],
  mac: {
    ...base.mac,
    target: ['dmg'],
    minimumSystemVersion: '13.0',
    identity: base.mac.identity || 'gmib Self-Signed Code Signing',
    extraResources: ['ffmpeg', 'ffprobe'].map(name => ({
      from: `${cache}/${name}-macos-X64`,
      to: name,
    })),
  },
  dmg: { artifactName: 'gmib-${version}-mac-intel.dmg', writeUpdateInfo: false },
};
