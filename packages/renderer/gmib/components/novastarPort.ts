const portColors = ['#264987', '#008477', '#7253a6', '#a14954', '#536c2d', '#9d5130'];

export const portColor = (port: number, sender = 0) =>
  portColors[(port + sender * 3) % portColors.length];

export const portStripe = (port: number, sender = 0) => ({
  borderLeft: 7,
  borderColor: portColor(port, sender),
});
