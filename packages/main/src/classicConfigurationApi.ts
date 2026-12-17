import express from 'express';

import { MAX_CLASSIC_BASE64_LENGTH, MAX_CLASSIC_FILE_BYTES } from '/@common/classicConfiguration';

import master, { ScreenWriteTargetError } from './MasterBrowser';
import {
  applyClassicReceivingCard,
  diagnoseClassicEthernet,
  exportClassicCardBackup,
  inspectClassicReceivingCard,
  RcfgxCompatibilityError,
  saveAppliedClassicCards,
  startClassicEthernetMeasurement,
} from './classicReceivingCard';
import {
  applyClassicTopology,
  ClassicTopologyChangedError,
  exportClassicTopology,
  inspectClassicTopology,
  readClassicTopology,
  restoreClassicTopology,
} from './classicTopology';

function requireRevision(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) {
    throw new TypeError(
      'Для записи нужна актуальная схема. Обновите GMIB до 5.8.1 или новее и повторите проверку.',
    );
  }
  return value;
}

function decodeFile(file: unknown) {
  if (!file || typeof file !== 'object' || !('filename' in file) || !('content' in file)) {
    throw new TypeError('Выберите файл конфигурации');
  }
  const { filename, content } = file;
  if (
    typeof filename !== 'string' ||
    !filename.length ||
    filename.length > 255 ||
    /[/\\\0]/.test(filename)
  ) {
    throw new TypeError('Некорректное имя файла конфигурации');
  }
  if (
    typeof content !== 'string' ||
    !content.length ||
    content.length > MAX_CLASSIC_BASE64_LENGTH
  ) {
    throw new RangeError('Недопустимый размер файла конфигурации');
  }
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length > MAX_CLASSIC_FILE_BYTES || bytes.toString('base64') !== content) {
    throw new TypeError('Некорректные данные файла конфигурации');
  }
  return { bytes, filename };
}

const api = express.Router();
api.post('/:operation', async (req, res) => {
  const {
    path,
    connectionId,
    file,
    targets,
    cabinetIndex,
    persist,
    confirmEmbeddedFlash,
    confirmReset,
    expectedRevision,
    compatibilityConfirmation,
    saveToken,
  } = req.body ?? {};
  const { operation } = req.params;
  if (typeof path !== 'string' || !path || typeof connectionId !== 'string' || !connectionId) {
    res.status(400).json({ message: 'Укажите подключённый контроллер' });
    return;
  }
  try {
    if (operation === 'diagnose-ethernet' || operation === 'start-ethernet') {
      if (operation === 'start-ethernet' && (confirmReset !== true || !Array.isArray(targets)))
        throw new TypeError('Подтвердите сброс счётчиков выбранных карт');
      const result = await master.withEthernetDiagnostics<unknown>(
        path,
        connectionId,
        (controller, assertCurrent, onProgress, topology) => {
          if (operation === 'diagnose-ethernet')
            return diagnoseClassicEthernet(
              controller,
              () => {
                assertCurrent();
                if (res.destroyed) throw new Error('Проверка отменена');
              },
              onProgress,
              topology,
            );
          return startClassicEthernetMeasurement(
            controller,
            requireRevision(expectedRevision),
            targets,
            assertCurrent,
            onProgress,
            topology,
          );
        },
      );
      res.json(result);
      return;
    }
    const result = await master.withClassicConfiguration<unknown>(
      path,
      connectionId,
      async (controller, assertCurrent, onProgress) => {
        switch (operation) {
          case 'read':
            return readClassicTopology(controller);
          case 'export-topology':
            return exportClassicTopology(controller, requireRevision(expectedRevision));
          case 'export-cards':
            return exportClassicCardBackup(
              controller,
              requireRevision(expectedRevision),
              assertCurrent,
              onProgress,
            );
          case 'restore-topology':
            return restoreClassicTopology(
              controller,
              requireRevision(expectedRevision),
              assertCurrent,
            );
          case 'inspect-topology':
          case 'apply-topology': {
            const { bytes, filename } = decodeFile(file);
            return operation === 'inspect-topology'
              ? inspectClassicTopology(controller, bytes, filename)
              : applyClassicTopology(
                  controller,
                  bytes,
                  filename,
                  requireRevision(expectedRevision),
                  assertCurrent,
                );
          }
          case 'inspect-card': {
            const { bytes, filename } = decodeFile(file);
            return inspectClassicReceivingCard(bytes, filename);
          }
          case 'save-card':
            if (typeof saveToken !== 'string' || !saveToken)
              throw new TypeError('Сначала примените RCFGX');
            return saveAppliedClassicCards(controller, saveToken, assertCurrent, onProgress);
          case 'apply-card': {
            if (
              !Number.isSafeInteger(cabinetIndex) ||
              !Array.isArray(targets) ||
              typeof persist !== 'boolean'
            ) {
              throw new TypeError(
                'Укажите конфигурацию кабинета, принимающие карты и режим сохранения',
              );
            }
            const { bytes, filename } = decodeFile(file);
            return applyClassicReceivingCard(
              controller,
              bytes,
              filename,
              cabinetIndex,
              targets,
              persist,
              {
                assertCurrent,
                onProgress,
                confirmEmbeddedFlash: confirmEmbeddedFlash === true,
                compatibilityConfirmation:
                  typeof compatibilityConfirmation === 'string'
                    ? compatibilityConfirmation
                    : undefined,
              },
            );
          }
          default:
            throw new ScreenWriteTargetError(404, 'Операция конфигурации не найдена');
        }
      },
      ['apply-topology', 'restore-topology', 'apply-card'].includes(operation),
    );
    res.json(result);
  } catch (error) {
    let status = 502;
    if (error instanceof RcfgxCompatibilityError) {
      res.status(409).json({
        code: 'rcfgx_compatibility',
        message: error.message,
        warnings: error.warnings,
        confirmation: error.confirmation,
      });
      return;
    }
    if (error instanceof ClassicTopologyChangedError) {
      res.status(409).json({ code: 'stale_topology', message: error.message });
      return;
    }
    if (error instanceof ScreenWriteTargetError) status = error.status;
    else if (error instanceof RangeError || error instanceof TypeError) status = 400;
    res.status(status).json({ message: error instanceof Error ? error.message : String(error) });
  }
});

export default api;
