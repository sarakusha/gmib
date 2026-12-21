// The profile is selected by the build command, never by the installed app or its OS.
const channel = process.env.GMIB_BUILD_PROFILE ?? 'main';
if (!['main', 'win7'].includes(channel)) throw new Error(`Unknown GMIB build profile: ${channel}`);

const legacy = channel === 'win7';
// Electron Legacy targets must stay independent of the current desktop Electron.
const targets = legacy ? { node: '24', chrome: '152' } : require('../.electron-vendors.cache.json');

module.exports = {
  channel,
  outDir: legacy ? 'dist-win7' : 'dist',
  ...targets,
};
