// Fixed at build time. An installed copy must never switch channels via its environment.
export const buildChannel = import.meta.env.VITE_GMIB_CHANNEL;
export const isWin7Build = buildChannel === 'win7';
export const isLegacyBuild = isWin7Build || buildChannel === 'mac-intel';
