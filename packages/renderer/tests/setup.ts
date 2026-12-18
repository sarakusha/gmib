// React checks this flag before flushing updates in act() across renderer tests.
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
