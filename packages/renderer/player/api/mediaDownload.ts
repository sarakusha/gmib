import { nanoid } from 'nanoid';
import { supportsFeature } from '/@common/capabilities';
import { toErrorMessage } from '/@common/helpers';
import type { MediaDownloadProgress } from '/@common/mediaDownload';
import { isRemoteSession, version } from '/@common/remote';

export const canDownloadMedia = (): boolean =>
  supportsFeature('mediaFileDownload', version, isRemoteSession);

export const downloadMedia = async (
  filename: string,
  onProgress?: (progress: MediaDownloadProgress) => void,
  signal?: AbortSignal,
): Promise<boolean> => {
  if (!canDownloadMedia()) throw new Error('Скачивание не поддерживается этой версией GMIB');
  if (signal?.aborted) return false;
  const requestId = nanoid();
  const cancel = () => window.media.cancelDownload(requestId);
  signal?.addEventListener('abort', cancel);
  try {
    // Always invoke the local preload: the destination belongs to the managing computer.
    return await window.media.download(filename, requestId, onProgress);
  } catch (error) {
    const message = toErrorMessage(error).replace(
      /^(?:Error: )?Error invoking remote method 'downloadMedia': (?:Error: )?/,
      '',
    );
    throw new Error(message, { cause: error });
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
};
