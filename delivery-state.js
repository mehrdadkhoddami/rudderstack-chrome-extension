(() => {
  const MAX_REQUESTS = 200;

  function boundedSet(map, key, value, limit = MAX_REQUESTS) {
    map.set(key, value);
    if (map.size > limit) map.delete(map.keys().next().value);
  }

  function begin(item, requestId, captureTime) {
    return false;
  }

  function register(state, requestId, keys) {
    boundedSet(state.reqMap, requestId, { keys: [...keys] });
    return false;
  }

  function applyResult(state, { requestId, status, ok, error, timestamp }, allowEarly = true) {
    requestId = state.aliases.get(requestId) || requestId;
    if (!requestId || (timestamp && timestamp <= state.clearedAt)) return false;
    const request = state.reqMap.get(requestId);
    const message = typeof error === 'string' ? error.slice(0, 256) : null;
    if (!request) return false;
    state.reqMap.delete(requestId);
    let changed = false;
    for (const key of request.keys) {
      const item = state.items.get(key);
      if (!item) continue;
      if (item.httpStatus === status && item.httpOk === (ok === true) && item.httpError === message) continue;
      item.httpStatus = status;
      item.httpOk = ok === true;
      item.httpError = message;
      changed = true;
    }
    return changed;
  }

  function aliasRequest() { return false; }


  function monitor({ canonicalFor, emitResult }) {
    return {
      has: () => false, remember() {}, alias() {}, capture() {}, removeTab() {},
      hookResult(tabId, message) {
        emitResult(tabId, canonicalFor(tabId, message.requestId) || message.requestId, message);
      },
    };
  }

  globalThis.RS_DELIVERY = { begin, register, applyResult, aliasRequest, monitor };
})();
