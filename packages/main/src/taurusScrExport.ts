import { makeStruct } from '@novastar/native/common';
import { ComplexLEDDisplayInfo } from '@novastar/native/ComplexLEDDisplayInfo';
import { GraphicsDVIPortInfo } from '@novastar/native/GraphicsDVIPortInfo';
import { LEDDisplyTypeEnum } from '@novastar/native/LEDDisplyType';
import MaxValue from '@novastar/native/MaxValue';
import { ScanBoardRegionInfo } from '@novastar/native/ScanBoardRegionInfo';
import { StandardLEDDisplayInfo } from '@novastar/native/StandardLEDDisplayInfo';
import SystemAddress from '@novastar/native/SystemAddress';
import { decodeScreenConfig, encodeScreenConfig, type ScrConfig } from '@novastar/screen';
import type { TaurusLedScreenConfiguration } from '@novastar/taurus';

import { convertScrToTaurusConfiguration, verifyTaurusConfiguration } from './taurusScr';

export function taurusScrConfig(configuration: TaurusLedScreenConfiguration): ScrConfig {
  const ports = new Map<number, Set<number>>();
  const screens = [...configuration.screens]
    .sort((a, b) => a.id - b.id)
    .map(screen => {
      const standard = screen.type === Number(LEDDisplyTypeEnum.StandardType);
      if (!standard && (screen.offset.x !== 0 || screen.offset.y !== 0)) {
        throw new RangeError('Сложная схема SCR не хранит отдельное смещение экрана Taurus');
      }
      if (!standard && screen.type !== Number(LEDDisplyTypeEnum.ComplexType)) {
        throw new RangeError(`Тип экрана Taurus ${screen.type} не поддерживается при экспорте SCR`);
      }
      if (![1, 2, 3, 4, 255].includes(screen.source)) {
        throw new RangeError(`Источник видео Taurus ${screen.source} не поддерживается в SCR`);
      }

      const grid = new Set<number>();
      const regions = screen.receivingCards.map(card => {
        if (
          !Number.isInteger(card.port) ||
          card.port < 0 ||
          card.port >= Number(SystemAddress.PORT_BROADCAST_ADDRESS) ||
          !Number.isInteger(card.connection) ||
          card.connection < 0 ||
          card.connection >= Number(MaxValue.MAX_PORT_LOADED_COUNT)
        ) {
          throw new RangeError('Недопустимый адрес принимающей карты Taurus');
        }
        const connections = ports.get(card.port) ?? new Set<number>();
        if (connections.has(card.connection)) {
          throw new RangeError(
            `Повтор адреса карты ${card.connection + 1} на порту ${card.port + 1}`,
          );
        }
        connections.add(card.connection);
        ports.set(card.port, connections);
        if (standard) {
          const { column, row } = card;
          if (
            column === undefined ||
            row === undefined ||
            !Number.isInteger(column) ||
            !Number.isInteger(row) ||
            column < 0 ||
            column >= screen.columns ||
            row < 0 ||
            row >= screen.rows
          ) {
            throw new RangeError('Карта Taurus находится вне сетки стандартного экрана SCR');
          }
          if (
            (card.xInPort !== 0 || card.yInPort !== 0) &&
            (card.xInPort !== column || card.yInPort !== row)
          ) {
            throw new RangeError(
              'Координаты карты в порту не совпадают с ячейкой стандартного SCR',
            );
          }
          const cell = row * screen.columns + column;
          if (grid.has(cell))
            throw new RangeError('В одной ячейке стандартного экрана SCR несколько карт');
          grid.add(cell);
        } else if (
          ![card.xInPort, card.yInPort].every(
            value => Number.isInteger(value) && value >= 0 && value <= 0xffff,
          )
        ) {
          throw new RangeError('Координаты карты в порту не помещаются в SCR');
        }
        // Standard SCR uses the two in-port fields for the cabinet grid indices.
        // Taurus may return zero for both on every card, even across several rows.
        return makeStruct(ScanBoardRegionInfo, {
          SenderIndex: 0,
          PortIndex: card.port,
          ConnectIndex: card.connection,
          X: screen.offset.x + card.x,
          Y: screen.offset.y + card.y,
          XInPort: standard ? card.column : card.xInPort,
          YInPort: standard ? card.row : card.yInPort,
          Width: card.width,
          Height: card.height,
          DVIIndex: screen.source,
        });
      });
      if (standard) {
        if (regions.length !== screen.columns * screen.rows) {
          throw new RangeError('Сетка стандартного экрана Taurus заполнена не полностью');
        }
        return makeStruct(StandardLEDDisplayInfo, {
          Type: LEDDisplyTypeEnum.StandardType,
          X: screen.offset.x,
          Y: screen.offset.y,
          ScanBoardCols: screen.columns,
          ScanBoardRows: screen.rows,
          ScannerRegionList: regions,
        });
      }
      return makeStruct(ComplexLEDDisplayInfo, {
        Type: LEDDisplyTypeEnum.ComplexType,
        ScanBoardRegionInfoList: regions,
      });
    });
  for (const [port, connections] of ports) {
    if (Math.max(...connections) !== connections.size - 1) {
      throw new RangeError(`На порту ${port + 1} пропущен адрес принимающей карты`);
    }
  }

  try {
    const decoded = decodeScreenConfig(
      encodeScreenConfig({
        version: 1006,
        dviVersion: 1001,
        dviInfo: makeStruct(GraphicsDVIPortInfo, {}),
        screens,
      }),
    );
    verifyTaurusConfiguration(configuration, convertScrToTaurusConfiguration(decoded));
    return decoded;
  } catch (error) {
    throw new Error(
      `Не удалось сохранить топологию Taurus в SCR без изменений: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
