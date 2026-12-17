import { Socket } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';

import { prepareCharon } from '../src/charonGreeting';

afterEach(() => vi.useRealTimers());

function setup() {
  const socket = new Socket();
  const ready = vi.fn();
  const busy = vi.fn();
  const receive = prepareCharon(socket, ready, busy);
  return { receive, ready, busy, socket };
}

it('intercepts BUSY before publishing, at every split including the last CRLF', () => {
  vi.useFakeTimers();
  const line = Buffer.from('BUSY 192.168.123.234\r\n');
  for (let split = 1; split < line.length; split++) {
    const { receive, ready, busy, socket } = setup();
    expect(receive(line.subarray(0, split))).toBe(false);
    vi.advanceTimersByTime(600);
    expect(busy).not.toHaveBeenCalled();
    expect(receive(line.subarray(split))).toBe(false);
    expect(busy).toHaveBeenCalledExactlyOnceWith('192.168.123.234');
    expect(socket.destroyed).toBe(true);
    vi.advanceTimersByTime(2500);
    expect(ready).not.toHaveBeenCalled();
  }
});

it('keeps quiet bridges usable, and distinguishes a late greeting from a NiBUS payload', () => {
  vi.useFakeTimers();
  const { receive, ready, busy, socket } = setup();
  vi.advanceTimersByTime(500);
  expect(ready).toHaveBeenCalledTimes(1);
  expect(receive(Buffer.from('BUSY 192.0.2.1\r\n'))).toBe(false);
  expect(busy).toHaveBeenCalledExactlyOnceWith('192.0.2.1');
  expect(socket.destroyed).toBe(true);
  const normal = setup();
  expect(normal.receive(Buffer.from([0x7e]))).toBe(true);
  expect(normal.receive(Buffer.from('BUSY 192.0.2.1\r\n'))).toBe(true);
  vi.advanceTimersByTime(2000);
  expect(normal.ready).toHaveBeenCalledTimes(1);
  expect(normal.busy).not.toHaveBeenCalled();
  normal.socket.destroy();
});

it.each([
  'BUSY 999.0.0.1\r\n',
  'BUSY 127.0.0.1\r\n',
  'BUSY 224.1.1.1\r\n',
  'BUSY 192.',
  'BUSY example.com\r\n',
  'BUSY 192.0.2.1:42\r\n',
])('never follows invalid or incomplete greeting %j', greeting => {
  vi.useFakeTimers();
  const { receive, ready, busy } = setup();
  expect(receive(Buffer.from(greeting))).toBe(false);
  vi.advanceTimersByTime(2000);
  expect(ready).not.toHaveBeenCalled();
  expect(busy).toHaveBeenCalledExactlyOnceWith(undefined);
});
