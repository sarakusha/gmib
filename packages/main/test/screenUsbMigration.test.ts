import { rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, expect, it, vi } from 'vitest';

const folder = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { DatabaseSync: Database } = await import('node:sqlite');
  const root = await mkdtemp(join(tmpdir(), 'gmib-usb-bindings-'));
  const filename = join(root, 'db.sqlite3');
  const old = new Database(filename);
  old.exec(`CREATE TABLE screen (id INTEGER PRIMARY KEY,name TEXT NOT NULL,left INTEGER,top INTEGER,
    flags INTEGER,brightnessFactor REAL,brightness INTEGER,zIndex INTEGER);
    INSERT INTO screen VALUES (7, 'Hall',0,0,0,0,43,0);
    CREATE TABLE address (address TEXT NOT NULL, screenId INTEGER NOT NULL);
    INSERT INTO address VALUES ('1.2.3',7);`);
  old.close();
  return { root, filename };
});
vi.mock('electron', () => ({ app: { getPath: () => folder.root, on: vi.fn(), quit: vi.fn() } }));
vi.mock('electron-log', () => ({ default: { log: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { dbReady, closeDatabase } from '../src/db';
import { loadScreen, setScreenUsbControllers } from '../src/screen';

afterAll(async () => {
  await closeDatabase();
  await rm(folder.root, { recursive: true, force: true });
});

it('migrates an existing screen without changing its brightness or addresses and persists the selected port', async () => {
  await dbReady;
  const before = await loadScreen(7);
  expect(before).toMatchObject({
    name: 'Hall',
    brightnessFactor: 0,
    brightness: 43,
    addresses: ['1.2.3'],
  });
  expect(before).not.toHaveProperty('usbControllers');
  await setScreenUsbControllers(7, ['/COM4']);
  expect(await loadScreen(7)).toEqual({ ...before, usbControllers: ['/COM4'] });
  await closeDatabase();
  const reopened = new DatabaseSync(folder.filename, { readOnly: true });
  try {
    expect(reopened.prepare('SELECT usbControllers FROM screen WHERE id=7').get()).toMatchObject({
      usbControllers: '["/COM4"]',
    });
  } finally {
    reopened.close();
  }
});
