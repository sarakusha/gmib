import { type BrowserWindow, type Rectangle, WebContentsView } from 'electron';

const views = new WeakMap<BrowserWindow, WebContentsView>();

// Cage controls the top-level window. Keep the page's actual viewport at the
// LED screen size so canvas, fixed layout and viewport units all agree.
export const placeKioskScreen = (window: BrowserWindow, bounds: Rectangle) => {
  let view = views.get(window);
  if (!view) {
    view = new WebContentsView({ webPreferences: { backgroundThrottling: false } });
    view.setBackgroundColor('#00000000');
    window.contentView.addChildView(view);
    views.set(window, view);
    const { webContents } = view;
    window.once('closed', () => {
      views.delete(window);
      if (!webContents.isDestroyed()) webContents.close();
    });
  }
  view.setBounds(bounds);
  return view.webContents;
};
