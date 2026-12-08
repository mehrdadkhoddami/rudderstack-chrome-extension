export function monitorNetwork(options) {
  const { emitBatch, match, validTab, isClosed, log, settingsReady } = options;
  const decoder = new TextDecoder();

  const recentCaptures = new Map();
  const candidatesByTab = new Map();
  const canonicalFor = (tabId, requestId) => recentCaptures.get(scopedId(tabId, requestId))?.canonical;
  const shouldInspect = () => true;
  function acceptNative(capture) { rememberCapture(capture); }
  function acceptHook(capture) {
    settingsReady.then(() => { if (match(capture.url)) rememberCapture(capture); });
  }
  function connected() {}
  function removeTab(tabId) {
    candidatesByTab.delete(tabId);
    for (const [id, capture] of recentCaptures) if (capture.tabId === tabId) recentCaptures.delete(id);
    delivery.removeTab(tabId);
  }

  const delivery = RS_DELIVERY.monitor({ ...options, canonicalFor });

  function scopedId(tabId, requestId) {
    return tabId + ':' + requestId;
  }

  function trimOlder(map, limit) {
    if (map.size > limit) map.delete(map.keys().next().value);
  }

  function rememberCapture(capture) {
    if (capture.via === 'hook' && !capture.requestId) {
      emitBatch(capture, null);
      return;
    }
    const id = scopedId(capture.tabId, capture.requestId);
    if (recentCaptures.has(id)) return;
    const now = Date.now();
    let candidates = candidatesByTab.get(capture.tabId);
    if (!candidates) {
      candidates = [];
      candidatesByTab.set(capture.tabId, candidates);
      trimOlder(candidatesByTab, 32);
    }
    const signature = JSON.stringify([capture.url, capture.batch.map(event => [event?.type, event?.messageId])]);
    let match;
    let bestDistance = 1000;
    for (let index = candidates.length - 1; index >= 0; index--) {
      const candidate = candidates[index];
      if (candidate.seenAt < now - 60000) {
        candidates.splice(index, 1);
        continue;
      }
      if (candidate.matched || candidate.via === capture.via || candidate.signature !== signature) continue;
      if (candidate.frameId !== capture.frameId) continue;
      if (candidate.documentId && capture.documentId && candidate.documentId !== capture.documentId) continue;
      const distance = Math.abs(candidate.startedAt - capture.startedAt);
      if (distance <= bestDistance) {
        match = candidate;
        bestDistance = distance;
      }
    }
    const canonical = match?.canonical || capture.requestId;
    if (match) match.matched = true;
    else {
      candidates.push({
        canonical, signature, via: capture.via, frameId: capture.frameId,
        documentId: capture.documentId, startedAt: capture.startedAt, seenAt: now,
      });
      if (candidates.length > 200) candidates.shift();
      emitBatch(capture, canonical);
    }
    recentCaptures.set(id, { canonical, tabId: capture.tabId });
    trimOlder(recentCaptures, 1600);
    if (match && capture.via === 'webRequest') delivery.alias(capture.tabId, capture.requestId, canonical);
    delivery.capture(capture.tabId, capture.requestId, canonical);
  }

  function parseBatch(raw) {
    if (!raw?.length) return null;
    let text = '';
    for (const { bytes } of raw) {
      if (bytes?.byteLength) text += decoder.decode(bytes, { stream: true });
      else if (!bytes) {
        decoder.decode();
        return null;
      }
    }
    text += decoder.decode();
    if (!text) return null;
    const value = JSON.parse(text);
    if (Array.isArray(value?.batch) && value.batch.length) return value.batch;
    if (Array.isArray(value) && value[0]?.messageId) return value;
    return null;
  }



  chrome.webRequest.onBeforeRequest.addListener(details => {
    if (details.method !== 'POST' || !validTab(details.tabId)) return;
    settingsReady.then(() => {
      if (!match(details.url) || isClosed(details.tabId) || !shouldInspect(details.tabId)) return;
      if (delivery.has(details.requestId)) return;
      let batch;
      try { batch = parseBatch(details.requestBody?.raw); }
      catch (error) { log('Request body unavailable', error.message); }
      if (!batch) return;
      const requestId = 'web:' + details.requestId;
      const capture = {
        batch, requestId, tabId: details.tabId, url: details.url, via: 'webRequest',
        frameId: details.frameId || 0, documentId: details.documentId,
        timestamp: details.timeStamp, startedAt: details.timeStamp,
      };
      delivery.remember(details.requestId, details.tabId, requestId);
      acceptNative(capture);
    });
  }, { urls: ['<all_urls>'] }, ['requestBody']);


  function observeHook(tabId, sender, message) {
    if (message.type === 'batchResult' && message.requestId) {
      delivery.hookResult(tabId, message);
      return;
    }
    if (message.type !== 'batchCaptured' || !Array.isArray(message.data) || !message.data.length) return;
    acceptHook({
      tabId, batch: message.data, requestId: message.requestId, url: message.url,
      frameId: sender.frameId || 0, documentId: sender.documentId, via: 'hook',
      timestamp: message.timestamp, startedAt: message.startedAt || message.timestamp || Date.now(),
    });
  }

  return { connected, observeHook, removeTab };
}
