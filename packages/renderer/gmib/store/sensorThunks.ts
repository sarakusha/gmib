import { isAnyOf } from '@reduxjs/toolkit';

import { startAppListening } from './listenerMiddleware';
import { calculate, changeInterval, pushSensorValue, SENSOR_TIMEOUT_MS } from './sensorsSlice';

let timeout = 0;

startAppListening({
  matcher: isAnyOf(changeInterval, pushSensorValue),
  effect(_, { dispatch }) {
    dispatch(calculate());
  },
});

startAppListening({
  actionCreator: calculate,
  effect(_, { dispatch, getState }) {
    // A faster sensor must not postpone expiry of another address or channel.
    window.clearTimeout(timeout);
    let next = Infinity;
    for (const sensors of Object.values(getState().sensors.sensors)) {
      for (const { current } of Object.values(sensors)) {
        if (current) next = Math.min(next, current[0] + SENSOR_TIMEOUT_MS);
      }
    }
    if (Number.isFinite(next)) {
      timeout = window.setTimeout(() => dispatch(calculate()), Math.max(0, next - Date.now()));
    }
  },
});
