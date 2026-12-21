const { outDir } = require('./build-profile.cjs');
const base = require('../.electron-builder-light.config.js');

module.exports = [
  // Keep packaged paths identical, without reading a previous main build.
  ...base.files.filter(file => file !== 'packages/**/dist/**'),
  ...['main', 'preload', 'renderer'].map(pkg => ({
    from: `packages/${pkg}/${outDir}`,
    to: `packages/${pkg}/dist`,
    filter: ['**/*', '!**/*.map'],
  })),
];
