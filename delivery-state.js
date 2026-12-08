(() => {
  const MAX_REQUESTS = 200;

  function boundedSet(map, key, value, limit = MAX_REQUESTS) {
    map.set(key, value);
    if (map.size > limit) map.delete(map.keys().next().value);
  }

  function begin(item, requestId, captureTime) {
    if (!requestId || item.latestRequestId === requestId) return false;
    if (item.attemptAt > captureTime) return false;
    item.attemptAt = captureTime;
    item.latestRequestId = requestId;
    delete item.httpStatus;
    delete item.httpOk;
    delete item.httpError;
    return true;
  }

  function register(state, requestId, keys) {
    boundedSet(state.reqMap, requestId, { keys: [...keys] });
    const result = state.earlyResults.get(requestId);
    if (result) {
      state.earlyResults.delete(requestId);
      applyResult(state, result);
    }
    return true;
  }

  function applyResult(state, { requestId, status, ok, error, timestamp }, allowEarly = true) {
    requestId = state.aliases.get(requestId) || requestId;
    if (!requestId || (timestamp && timestamp <= state.clearedAt)) return false;
    const request = state.reqMap.get(requestId);
    const message = typeof error === 'string' ? error.slice(0, 256) : null;
    if (!request) {
      if (!allowEarly || state.earlyResults.has(requestId)) return false;
      boundedSet(state.earlyResults, requestId, { requestId, status, ok, error: message, timestamp });
      return true;
    }
    state.reqMap.delete(requestId);
    for (const key of request.keys) {
      const item = state.items.get(key);
      if (!item || item.latestRequestId !== requestId) continue;
      if (item.httpStatus === status && item.httpOk === (ok === true) && item.httpError === message) continue;
      item.httpStatus = status;
      item.httpOk = ok === true;
      item.httpError = message;
    }
    return true;
  }

  function aliasRequest(state, requestId, canonical) {
    boundedSet(state.aliases, requestId, canonical);
    return true;
  }



  function monitor(options) {
    const { settingsReady, match, validTab, canonicalFor, emitResult, rememberAlias, recoverResult } = options;
    const native = new Map();
    const early = new Map();
    const hookKey = (tabId, requestId) => tabId + ':' + requestId;

    function complete(details, status, ok, error) {
      if (details.method !== 'POST' || !validTab(details.tabId)) return;
      settingsReady.then(() => {
        const request = native.get(details.requestId);
        const result = { status, ok, error, timestamp: details.timeStamp, via: 'webRequest' };
        if (!request) {
          if (match(details.url)) recoverResult(details.tabId, { ...result, requestId: 'web:' + details.requestId });
          return;
        }
        native.delete(details.requestId);
        emitResult(request.tabId, canonicalFor(request.tabId, request.requestId) || request.requestId, result);
      });
    }
    chrome.webRequest.onCompleted.addListener(details => {
      const status = details.statusCode;
      complete(details, status, status >= 200 && status < 300);
    }, { urls: ['<all_urls>'] });
    chrome.webRequest.onErrorOccurred.addListener(details => complete(details, 0, false, details.error),
      { urls: ['<all_urls>'] });

    return {
      has: id => native.has(id),
      remember(id, tabId, requestId) { boundedSet(native, id, { tabId, requestId }, 600); },
      alias: rememberAlias,
      capture(tabId, requestId, canonical) {
        const key = hookKey(tabId, requestId);
        const result = early.get(key);
        if (!result) return;
        early.delete(key);
        emitResult(tabId, canonical, result);
      },
      hookResult(tabId, message) {
        if (message.responseType === 'opaque' || message.responseType === 'opaqueredirect') return;
        const requestId = canonicalFor(tabId, message.requestId);
        if (requestId) emitResult(tabId, requestId, message);
        else boundedSet(early, hookKey(tabId, message.requestId), message, 300);
      },
      removeTab(tabId) {
        for (const [id, request] of native) if (request.tabId === tabId) native.delete(id);
        const prefix = tabId + ':';
        for (const id of early.keys()) if (id.startsWith(prefix)) early.delete(id);
      },
    };
  }

  globalThis.RS_DELIVERY = { begin, register, applyResult, aliasRequest, monitor };
})();
