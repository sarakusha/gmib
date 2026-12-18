import { ipcRenderer } from 'electron';
import type { MediaDownloadProgress } from '/@common/mediaDownload';

const media = {
  async download(
    filename: string,
    requestId: string,
    onProgress?: (progress: MediaDownloadProgress) => void,
  ): Promise<boolean> {
    const listener = (_event: unknown, id: string, progress: MediaDownloadProgress) => {
      if (id === requestId) onProgress?.(progress);
    };
    ipcRenderer.on('mediaDownloadProgress', listener);
    try {
      return (await ipcRenderer.invoke('downloadMedia', filename, requestId)) === true;
    } finally {
      ipcRenderer.removeListener('mediaDownloadProgress', listener);
    }
  },
  cancelDownload: (requestId: string) => ipcRenderer.send('cancelMediaDownload', requestId),
};

export default media;
