type ConnectionOptions = {
  sourceId?: number;
  onOpen: (recovered: boolean) => void;
  restore?: () => Promise<unknown>;
  onDisconnect?: () => void;
  onMessage: (event: MessageEvent<string>) => void;
  probe?: (signal: AbortSignal) => Promise<boolean>;
  createSocket?: () => WebSocket;
};

const IDLE_MS = 5000;
const PROBE_TIMEOUT_MS = 5000;

// Each renderer owns its subscription. Reopen it after host restarts, and let
// the caller reload the snapshot to recover events missed while disconnected.
export const connectEvents = (
  url: string,
  {
    sourceId = 0,
    onOpen,
    restore,
    onDisconnect,
    onMessage,
    probe,
    createSocket = () => new WebSocket(url),
  }: ConnectionOptions,
): (() => void) => {
  let socket: WebSocket | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let pending: AbortController | undefined;
  let retryDelay = 1000;
  let recovering = false;
  let disposed = false;

  const cancelWatchdog = () => {
    clearTimeout(watchdog);
    pending?.abort();
    pending = undefined;
  };

  const detach = () => {
    cancelWatchdog();
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    socket.close();
    socket = undefined;
  };

  const retry = () => {
    if (disposed || retryTimer !== undefined) return;
    detach();
    recovering = true;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      connect();
    }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 15000);
    onDisconnect?.();
  };

  // A dropped route may leave a WebSocket open. An idle player is normal, so
  // check reachability only during silence and let fresh events win over a slow probe.
  const watchIdle = () => {
    cancelWatchdog();
    if (!probe) return;
    const check = async () => {
      const request = new AbortController();
      pending = request;
      watchdog = setTimeout(retry, PROBE_TIMEOUT_MS);
      let ok = false;
      try {
        ok = await probe(request.signal);
      } catch {
        // A superseded or disposed probe is ignored below.
      }
      if (pending !== request) return;
      pending = undefined;
      if (ok) watchIdle();
      else retry();
    };
    watchdog = setTimeout(() => void check(), IDLE_MS);
  };

  const connect = () => {
    if (disposed) return;
    try {
      const current = createSocket();
      socket = current;
      let ready = false;
      const disconnected = () => {
        if (socket === current) retry();
      };
      const connected = () => {
        if (socket !== current) return;
        ready = true;
        watchIdle();
        retryDelay = 1000;
        onOpen(recovering);
        recovering = false;
      };
      watchdog = setTimeout(disconnected, 10000);
      current.onopen = () => {
        if (disposed || socket !== current) return;
        try {
          current.send(JSON.stringify({ sourceId }));
        } catch {
          retry();
          return;
        }
        // Keep the connection deadline and input lock until the host has
        // returned a fresh snapshot. A retired socket cannot unlock its successor.
        if (recovering && restore) void restore().then(connected, disconnected);
        else connected();
      };
      current.onmessage = event => {
        if (disposed || socket !== current) return;
        if (ready) watchIdle();
        onMessage(event);
      };
      current.onerror = disconnected;
      current.onclose = disconnected;
    } catch {
      retry();
    }
  };

  connect();
  return () => {
    disposed = true;
    clearTimeout(retryTimer);
    detach();
  };
};
