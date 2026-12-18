import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canDownloadMedia, downloadMedia } from './mediaDownload';

const state = vi.hoisted(() => ({ remote: true, version: '3.6.5' as string | undefined }));
vi.mock('/@common/remote', () => ({
  get isRemoteSession() {
    return state.remote;
  },
  get version() {
    return state.version;
  },
}));
const save = vi.fn();
const cancelDownload = vi.fn();
beforeEach(() => {
  state.remote = true;
  state.version = '3.6.5';
  save.mockReset().mockResolvedValue(true);
  cancelDownload.mockReset();
  Object.defineProperty(window, 'media', {
    configurable: true,
    value: { download: save, cancelDownload },
  });
});

describe('media downloads compatibility and local destination', () => {
  it.each([
    ['3.6.4', false],
    ['3.6.5', true],
    ['5.7.5', true],
    [undefined, true],
  ])('checks remote host %s before calling local IPC', async (version, supported) => {
    state.version = version;
    expect(canDownloadMedia()).toBe(supported);
    if (supported) {
      await expect(downloadMedia('Тест #1.mkv')).resolves.toBe(true);
      expect(save).toHaveBeenCalledWith(
        'Тест #1.mkv',
        expect.stringMatching(/^[\w-]{1,80}$/),
        undefined,
      );
    } else {
      await expect(downloadMedia('test.mkv')).rejects.toThrow('не поддерживается');
      expect(save).not.toHaveBeenCalled();
    }
  });
  it('allows local downloads regardless of version', async () => {
    state.remote = false;
    state.version = '3.6.4';
    await expect(downloadMedia('test.mkv')).resolves.toBe(true);
  });
  it('preserves cancellation', async () => {
    save.mockResolvedValue(false);
    await expect(downloadMedia('test.mkv')).resolves.toBe(false);
  });
  it('only cancels the active request and detaches the signal after completion', async () => {
    const first = new AbortController();
    const second = new AbortController();
    const progress = vi.fn();
    const a = downloadMedia('a.mkv', progress, first.signal);
    const b = downloadMedia('b.mkv', progress, second.signal);
    const requestId = save.mock.calls[0][1];
    expect(save.mock.calls[1][1]).not.toBe(requestId);
    expect(save.mock.calls[0][2]).toBe(progress);
    first.abort();
    await Promise.all([a, b]);
    second.abort();
    expect(cancelDownload).toHaveBeenCalledExactlyOnceWith(requestId);
  });
  it('propagates download errors for the UI to display', async () => {
    save.mockRejectedValue(
      new Error("Error invoking remote method 'downloadMedia': Error: HTTP 404"),
    );
    await expect(downloadMedia('test.mkv')).rejects.toThrow(/^HTTP 404$/);
  });
});
