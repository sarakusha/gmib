// The profile is selected by the build command, never by the installed app or its OS.
const channel = process.env.GMIB_BUILD_PROFILE ?? 'main';
if (!['main', 'win7', 'mac-intel'].includes(channel))
  throw new Error(`Unknown GMIB build profile: ${channel}`);

// Electron Legacy targets must stay independent of the current desktop Electron.
const targets =
  channel === 'win7' ? { node: '24', chrome: '152' } : require('../.electron-vendors.cache.json');

module.exports = {
  channel,
  outDir: channel === 'main' ? 'dist' : `dist-${channel}`,
  ...targets,
};
