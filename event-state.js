// Shared by the service worker and the panel's local history mode.
(() => {
  const MAX_ITEMS = 200;
  const MAX_BYTES = 512 * 1024;
  const TYPES = new Set(['track', 'page', 'screen', 'identify', 'group', 'alias']);

  function create() {
    return {
      items: new Map(), sentIds: new Set(), pinnedIds: new Set(),
      reqMap: new Map(), earlyResults: new Map(), aliases: new Map(), clearedIds: new Set(),
      clearedAt: 0, revision: 0, loaded: false,
    };
  }

  function keys(tabId) {
    return ['allItems', 'sentIds', 'pinned', 'eventMeta'].map(name => name + '_' + tabId);
  }

  function hydrate(tabId, values) {
    const state = create();
    const [items, sent, pinned, meta] = keys(tabId);
    function parse(key, fallback) {
      try { return JSON.parse(values[key]) ?? fallback; } catch { return fallback; }
    }
    function list(value) { return Array.isArray(value) ? value : []; }
    for (const entry of list(parse(items, []))) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].startsWith(tabId + ':') && entry[1]) {
        state.items.set(entry[0], entry[1]);
      }
    }
    state.sentIds = new Set(list(parse(sent, [])));
    state.pinnedIds = new Set(list(parse(pinned, [])));
    const saved = parse(meta, {});
    state.reqMap = new Map(list(saved.requests).filter(Array.isArray));
    state.earlyResults = new Map(list(saved.earlyResults).filter(Array.isArray));
    state.aliases = new Map(list(saved.aliases).filter(Array.isArray));
    state.clearedIds = new Set(list(saved.clearedIds));
    state.clearedAt = saved.clearedAt || 0;
    state.revision = saved.revision || 0;
    state.loaded = true;
    return state;
  }

  function compare(state, a, b) {
    return Number(state.pinnedIds.has(b[1].msgId)) - Number(state.pinnedIds.has(a[1].msgId))
      || (b[1].timestamp || 0) - (a[1].timestamp || 0);
  }

  function snapshot(tabId, state, byteLimit = MAX_BYTES) {
    const [items, sent, pinned, meta] = keys(tabId);
    const encoder = new TextEncoder();
    const size = value => encoder.encode(value).byteLength;
    const selected = [];
    let remaining = byteLimit;
    for (const [key, item] of [...state.items].sort((a, b) => compare(state, a, b))) {
      if (selected.length >= MAX_ITEMS) break;
      const { value, propertiesKey, ...compact } = item;
      if (!compact.parsedValue && value !== undefined) compact.value = value;
      const cost = size(JSON.stringify([key, compact])) + 1;
      if (cost > remaining) continue;
      selected.push([key, compact]);
      remaining -= cost;
    }
    state.items = new Map(selected);
    const keptIds = new Set(selected.map(([, item]) => item.msgId));
    state.sentIds = new Set([...state.sentIds].filter(id => keptIds.has(id)));
    state.pinnedIds = new Set([...state.pinnedIds].filter(id => keptIds.has(id)));
    for (const [id, request] of state.reqMap) {
      request.keys = (request.keys || []).filter(key => state.items.has(key));
      if (!request.keys.length) state.reqMap.delete(id);
    }
    const metadata = JSON.stringify({
      requests: [...state.reqMap], earlyResults: [...state.earlyResults], aliases: [...state.aliases],
      clearedIds: [...state.clearedIds], clearedAt: state.clearedAt,
      revision: state.revision,
    });
    return {
      [items]: JSON.stringify(selected), [sent]: JSON.stringify([...state.sentIds]),
      [pinned]: JSON.stringify([...state.pinnedIds]), [meta]: metadata,
    };
  }

  function ingestStorage(state, tabId, items, capturedAt) {
    if (capturedAt && capturedAt <= state.clearedAt) return false;
    let changed = false;
    for (const [msgId, item] of Object.entries(items || {})) {
      const key = tabId + ':' + msgId;
      if (!item || state.clearedIds.has(msgId) || item.timestamp <= state.clearedAt) continue;
      const previous = state.items.get(key);
      if (previous) {
        const verified = item.ownership === 'document';
        const queuedBeforeBatch = previous.source === 'batch' && item.timestamp <= previous.firstNetworkAt;
        if (!verified || (previous.ownership !== 'unknown' && !queuedBeforeBatch)) continue;
      }
      state.items.set(key, { ...previous, ...item, source: 'localStorage', msgId });
      changed = true;
    }
    return changed;
  }

  function ingestBatch(state, tabId, batch, timestamp, requestId, startedAt) {
    const captureTime = startedAt || timestamp || Date.now();
    if (captureTime <= state.clearedAt) return false;
    const requestKeys = new Set();
    let changed = false;
    for (const event of batch) {
      if (!event?.messageId || !TYPES.has(event.type)) continue;
      const msgId = String(event.messageId);
      const key = tabId + ':' + msgId;
      let item = state.items.get(key);
      if (!item || item.ownership === 'unknown') {
        item = {
          parsedValue: event, originalKey: event.event || event.name || event.type,
          eventType: event.type, timestamp: Date.parse(event.originalTimestamp) || timestamp || Date.now(),
          source: 'batch', msgId, firstNetworkAt: captureTime,
        };
        state.items.set(key, item);
        changed = true;
      }
      if (!state.sentIds.has(msgId)) {
        state.sentIds.add(msgId);
        changed = true;
      }
      requestKeys.add(key);
      changed = RS_DELIVERY.begin(item, requestId, captureTime) || changed;
    }
    if (requestId && requestKeys.size) changed = RS_DELIVERY.register(state, requestId, requestKeys) || changed;
    return changed;
  }

  function clear(state, queuedIds, clearedAt) {
    for (const [id, item] of state.items) {
      if (item.source === 'localStorage') {
        state.clearedIds.add(item.msgId || id);
      }
    }
    for (const id of queuedIds) state.clearedIds.add(id);
    state.clearedIds = new Set([...state.clearedIds].slice(-1500));
    state.clearedAt = clearedAt;
    for (const collection of [state.items, state.sentIds, state.pinnedIds, state.reqMap, state.earlyResults, state.aliases]) {
      collection.clear();
    }
  }

  globalThis.RS_EVENT_STATE = {
    create, keys, hydrate, snapshot, ingestStorage, ingestBatch, clear,
    applyResult: RS_DELIVERY.applyResult, aliasRequest: RS_DELIVERY.aliasRequest,
  };
})();
