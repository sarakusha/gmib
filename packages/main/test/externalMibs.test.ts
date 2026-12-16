import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalMib } from '/@common/externalMib';
import {
  bindExternalMibs,
  getExternalMibs,
  listExternalMibs,
  openExternalMib,
  readExternalMib,
  removeExternalMib,
} from '../src/externalMibs';

const mock = vi.hoisted(() => ({
  definitions: [] as ExternalMib[],
  showOpenDialog: vi.fn(),
  showMessageBox: vi.fn(),
  showErrorBox: vi.fn(),
  notify: vi.fn(),
}));
vi.mock('electron', () => ({ dialog: mock }));
vi.mock('electron-store', () => ({
  default: class {
    get() {
      return mock.definitions;
    }
    set(_: string, value: ExternalMib[]) {
      mock.definitions = structuredClone(value);
    }
  },
}));

const schema = `<?xml version="1.0" encoding="UTF-8"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xs:element name="device" type="Demo"/>
  <xs:complexType name="Demo">
    <xs:annotation>Датчик<xs:appinfo>
      <mib_version>1</mib_version><device_type>0xfee1</device_type>
    </xs:appinfo></xs:annotation>
    <xs:attribute name="temperature" type="xs:short">
      <xs:annotation>Температура<xs:appinfo><access>r</access><nms_id>3</nms_id></xs:appinfo></xs:annotation>
    </xs:attribute>
  </xs:complexType>
</xs:schema>`;

describe('external NiBUS files', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'gmib-mib-'));
    vi.clearAllMocks();
    mock.definitions = [];
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('opens the file picker only for the GMIB main frame', () => {
    const on = vi.fn();
    const mainFrame = {};
    bindExternalMibs({
      ipc: { handle: vi.fn(), on },
      once: vi.fn(),
      mainFrame,
    } as unknown as Electron.WebContents);
    const open = on.mock.calls.find(([channel]) => channel === 'openExternalMib')![1];
    mock.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    open({ senderFrame: {} });
    expect(mock.showOpenDialog).not.toHaveBeenCalled();
    open({ senderFrame: mainFrame });
    expect(mock.showOpenDialog).toHaveBeenCalledOnce();
  });

  it('stores the converted description, honors cancel, then replaces it from JSON', async () => {
    const handle = vi.fn();
    const once = vi.fn();
    const mainFrame = {};
    bindExternalMibs({
      ipc: { handle, on: vi.fn() },
      once,
      send: mock.notify,
      isDestroyed: () => false,
      mainFrame,
    } as unknown as Electron.WebContents);
    const [channel, request] = handle.mock.calls[0];
    expect(channel).toBe('getExternalMibs');
    expect(request({ senderFrame: mainFrame })).toEqual([]);
    const xsd = join(dir, 'Мой датчик.MIB.XSD');
    const json = join(dir, 'Мой датчик.mib.json');
    await writeFile(xsd, schema);
    mock.showOpenDialog.mockResolvedValue({ filePaths: [xsd] });
    await openExternalMib();
    expect(await readFile(xsd, 'utf8')).toBe(schema);
    expect(mock.notify).toHaveBeenCalledWith('externalMib', {
      name: 'Мой датчик',
      data: expect.objectContaining({ device: 'Demo' }),
    });
    const [saved] = getExternalMibs();
    await rm(xsd);
    const changed = JSON.stringify(saved.data).replace('Температура', 'Показание');
    await writeFile(json, '\uFEFF' + changed);
    mock.showOpenDialog.mockResolvedValue({ filePaths: [json] });
    mock.showMessageBox.mockResolvedValueOnce({ response: 1 });
    await openExternalMib();
    expect(getExternalMibs()).toEqual([saved]);
    expect(mock.notify).toHaveBeenCalledTimes(2);
    mock.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await openExternalMib();
    expect(getExternalMibs()).toEqual([{ name: saved.name, data: JSON.parse(changed) }]);
    expect(mock.notify).toHaveBeenCalledTimes(4);
    expect(mock.notify).toHaveBeenLastCalledWith('externalMibsChanged', [
      { name: saved.name, deviceType: 0xfee1, version: '1', builtIn: false },
    ]);
    expect(request({ senderFrame: mainFrame })).toEqual(getExternalMibs());
    expect(request({ senderFrame: {} })).toEqual([]);
    expect(mock.showErrorBox).not.toHaveBeenCalled();
    once.mock.calls[0][1]();
  });

  it('only removes the confirmed local copy, keeping the source and other descriptions', async () => {
    const path = join(dir, 'charon.mib.xsd');
    await writeFile(path, schema.replace('0xfee1', '0xC101'));
    const override = await readExternalMib(path);
    const extra = { ...override, name: 'custom' };
    mock.definitions = [extra, override];
    expect(listExternalMibs()).toEqual([
      { name: 'custom', deviceType: 0xc101, version: '1', builtIn: false },
      { name: 'charon', deviceType: 0xc101, version: '1', builtIn: true },
    ]);
    mock.showMessageBox.mockResolvedValueOnce({ response: 1 });
    await removeExternalMib('charon');
    expect(getExternalMibs()).toEqual([extra, override]);
    expect(mock.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({ buttons: ['Вернуть встроенное', 'Отмена'], defaultId: 1 }),
    );
    mock.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await removeExternalMib('charon');
    expect(getExternalMibs()).toEqual([extra]);
    expect(await readExternalMib(path)).toEqual(override);
    await removeExternalMib('charon');
    expect(mock.showMessageBox).toHaveBeenCalledTimes(2);
    mock.showMessageBox.mockResolvedValueOnce({ response: 0 });
    await removeExternalMib('custom');
    expect(mock.showMessageBox).toHaveBeenLastCalledWith(
      expect.objectContaining({ buttons: ['Удалить', 'Отмена'] }),
    );
    expect(getExternalMibs()).toEqual([]);
  });

  it.each([
    ['bad.json', '{}'],
    ['bad.mib.json', '{'],
    ['bad.mib.json', '{"device":"unknown","types":{}}'],
    ['bad.mib.xsd', '<schema><element/></schema>'],
  ])('does not replace a saved definition with invalid input from %s', async (file, source) => {
    const path = join(dir, file);
    await writeFile(path, source);
    const original = join(dir, 'original.mib.xsd');
    await writeFile(original, schema);
    const saved = { ...(await readExternalMib(original)), name: 'bad' };
    mock.definitions = [saved];
    mock.showOpenDialog.mockResolvedValue({ filePaths: [path] });
    await openExternalMib();
    expect(mock.showErrorBox).toHaveBeenCalledOnce();
    expect(mock.notify).not.toHaveBeenCalled();
    expect(getExternalMibs()).toEqual([saved]);
  });
});
