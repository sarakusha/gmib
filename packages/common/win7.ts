// Fixed at build time. An installed copy must never switch channels via its environment.
export const isWin7Build = import.meta.env.VITE_GMIB_CHANNEL === 'win7';
