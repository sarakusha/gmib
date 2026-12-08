import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  convertScrToTaurusConfiguration,
  inspectTaurusScr,
  verifyTaurusConfiguration,
  writeAndVerifyTaurusConfiguration,
} from '../src/taurusScr';

describe('Taurus SCR conversion', () => {
  it('imports a NovaLCT SCR with a DVI extension through the file inspection API', () => {
    // Fixture from sarakusha/novastar, cfg/test.scr at @novastar/screen@3.0.0.
    const filename = path.join(import.meta.dirname, 'fixtures', 'novastar-test.scr');
    const { target } = inspectTaurusScr(filename, { screens: [] }, false);

    expect(target.screens).toHaveLength(1);
    const [screen] = target.screens;
    expect(screen).toMatchObject({
      source: 255,
      size: { width: 200, height: 120 },
      portOrder: [0, 1, 2],
    });
    expect(screen.receivingCards).toHaveLength(15);
    expect(screen.receivingCards.at(-1)).toMatchObject({ port: 2, connection: 4, x: 160, y: 80 });
  });

  it('converts explicit NovaLCT regions to Taurus topology', () => {
    const result = convertScrToTaurusConfiguration({
      version: 1006,
      dviVersion: 1001,
      dviInfo: {} as never,
      screens: [
        {
          Type: 1,
          X: 4,
          Y: 5,
          ScanBdCols: 2,
          ScanBdRows: 1,
          ScannerRegionList: [
            {
              SenderIndex: 0,
              PortIndex: 0,
              ConnectIndex: 0,
              X: 0,
              Y: 0,
              XInPort: 0,
              YInPort: 0,
              Width: 756,
              Height: 192,
              DVIIndex: 1,
            },
            {
              SenderIndex: 0,
              PortIndex: 1,
              ConnectIndex: 0,
              X: 756,
              Y: 0,
              XInPort: 1,
              YInPort: 0,
              Width: 756,
              Height: 192,
              DVIIndex: 1,
            },
          ],
          ScanBoardCols: 1,
          ScanBoardRows: 1,
        } as never,
      ],
    });

    expect(result).toEqual({
      screens: [
        {
          id: 0,
          source: 1,
          type: 1,
          columns: 2,
          rows: 1,
          offset: { x: 4, y: 5 },
          portNumber: 2,
          portOrder: [0, 1],
          receivingCards: [
            {
              x: 0,
              y: 0,
              xInPort: 0,
              yInPort: 0,
              width: 756,
              height: 192,
              port: 0,
              connection: 0,
              column: 0,
              row: 0,
            },
            {
              x: 756,
              y: 0,
              xInPort: 1,
              yInPort: 0,
              width: 756,
              height: 192,
              port: 1,
              connection: 0,
              column: 1,
              row: 0,
            },
          ],
          size: { width: 1512, height: 192 },
        },
      ],
    });
  });

  it('accepts a device response with receiving cards in a different order', () => {
    const first = {
      id: 0,
      source: 1,
      type: 1,
      columns: 2,
      rows: 1,
      offset: { x: 0, y: 0 },
      portNumber: 2,
      portOrder: [0, 1],
      receivingCards: [
        {
          x: 0,
          y: 0,
          xInPort: 0,
          yInPort: 0,
          width: 756,
          height: 192,
          port: 0,
          connection: 0,
          column: 0,
          row: 0,
        },
        {
          x: 756,
          y: 0,
          xInPort: 1,
          yInPort: 0,
          width: 756,
          height: 192,
          port: 1,
          connection: 0,
          column: 1,
          row: 0,
        },
      ],
      size: { width: 1512, height: 192 },
    };

    expect(() =>
      verifyTaurusConfiguration(
        { screens: [first] },
        {
          screens: [
            {
              ...first,
              portOrder: [0],
              receivingCards: [...first.receivingCards]
                .reverse()
                .map(card => ({ ...card, xInPort: 0, yInPort: 0 })),
            },
          ],
        },
      ),
    ).not.toThrow();
  });

  it('still rejects a different physical receiving-card port', () => {
    const first = {
      id: 0,
      source: 1,
      type: 1,
      columns: 1,
      rows: 1,
      offset: { x: 0, y: 0 },
      portNumber: 2,
      portOrder: [0, 1],
      receivingCards: [
        {
          x: 0,
          y: 0,
          xInPort: 0,
          yInPort: 0,
          width: 756,
          height: 192,
          port: 1,
          connection: 0,
          column: 0,
          row: 0,
        },
      ],
      size: { width: 756, height: 192 },
    };

    expect(() =>
      verifyTaurusConfiguration(
        { screens: [first] },
        {
          screens: [
            {
              ...first,
              receivingCards: [{ ...first.receivingCards[0], port: 0 }],
            },
          ],
        },
      ),
    ).toThrow('different screen topology');
  });

  it('accepts a timed-out write when Taurus already applied the topology', async () => {
    const expected = {
      screens: [
        {
          id: 0,
          source: 1,
          type: 1,
          columns: 1,
          rows: 1,
          offset: { x: 0, y: 0 },
          portNumber: 1,
          portOrder: [0],
          receivingCards: [
            {
              x: 0,
              y: 0,
              xInPort: 0,
              yInPort: 0,
              width: 756,
              height: 192,
              port: 0,
              connection: 0,
              column: 0,
              row: 0,
            },
          ],
          size: { width: 756, height: 192 },
        },
      ],
    };
    const client = {
      setLedScreenConfiguration: async () => {
        throw new Error('Taurus request 5 timed out');
      },
      getLedScreenConfiguration: async () => expected,
    };

    await expect(writeAndVerifyTaurusConfiguration(client, expected, 0)).resolves.toEqual(expected);
  });

  it('does not hide a rejected topology write', async () => {
    const client = {
      setLedScreenConfiguration: async () => {
        throw new Error('Taurus request failed with status 0x1');
      },
      getLedScreenConfiguration: async () => ({ screens: [] }),
    };

    await expect(writeAndVerifyTaurusConfiguration(client, { screens: [] }, 0)).rejects.toThrow(
      'status 0x1',
    );
  });
});
