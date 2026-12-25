// GMIB pacing for continuous controls. Each destination has its own clock.
const updatesPerSecond = 30;
const interval = 1000 / updatesPerSecond;
// Allow one second of independent TCP requests. A stalled HTTP route must not
// accumulate an unbounded number of requests even if the host stops replying.
const maxTcpWrites = updatesPerSecond;

type Update = {
  value: number;
  write: () => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

class BrightnessOutput {
  private active = 0;
  private last?: number;
  private turn?: Update;
  private latest?: Update;
  private timer?: ReturnType<typeof setTimeout>;
  private next = 0;

  constructor(
    private readonly capacity: number,
    private readonly idle: () => void,
  ) {}

  submit(value: number, limit: number, write: Update['write']): Promise<void> {
    const pending = this.latest;
    const previous = this.turn?.value ?? this.last;
    // Keep a reversal (e.g. down to zero and back up) and the final level.
    // A lower safety ceiling always takes precedence over an earlier peak.
    if (this.turn && this.turn.value > limit) {
      this.turn.resolve();
      this.turn = undefined;
    }
    if (
      pending &&
      previous !== undefined &&
      pending.value <= limit &&
      (pending.value - previous) * (value - pending.value) < 0
    ) {
      this.turn?.resolve();
      this.turn = pending;
    } else pending?.resolve();
    return new Promise<void>((resolve, reject) => {
      this.latest = { value, write, resolve, reject };
      this.pump();
    });
  }

  private pump() {
    if (this.timer !== undefined || this.active >= this.capacity) return;
    const update = this.turn ?? this.latest;
    if (!update) {
      if (!this.active) this.idle();
      return;
    }
    if (this.turn) this.turn = undefined;
    else this.latest = undefined;
    this.last = update.value;
    this.active++;
    const now = performance.now();
    // Carry fractional milliseconds across frames without catching up in bursts.
    this.next = (this.next < now - 1 ? now : this.next) + interval;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.pump();
      },
      Math.round(this.next - now),
    );
    void update
      .write()
      .then(update.resolve, update.reject)
      .finally(() => {
        this.active--;
        this.pump();
      });
  }
}

const stores = new WeakMap<object, Map<string, BrightnessOutput>>();

export function sendBrightness(
  store: object,
  key: string,
  parallel: boolean,
  value: number,
  limit: number,
  write: Update['write'],
) {
  let outputs = stores.get(store);
  if (!outputs) {
    outputs = new Map();
    stores.set(store, outputs);
  }
  let output = outputs.get(key);
  if (!output) {
    output = new BrightnessOutput(parallel ? maxTcpWrites : 1, () => outputs.delete(key));
    outputs.set(key, output);
  }
  return output.submit(value, limit, write);
}
