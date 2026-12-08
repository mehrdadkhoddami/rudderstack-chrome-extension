// Used in the isolated page world, including the panel's direct-scan fallback.
(() => {
  const types = new Set(['track', 'page', 'screen', 'identify', 'group', 'alias']);

  function matches(key, patterns) {
    return typeof key === 'string' && (
      (patterns.patternRudder && key.startsWith('rudder_') && key.endsWith('.batchQueue'))
      || (patterns.patternQueue && key.startsWith('queue.'))
      || patterns.customRules.some(rule =>
        rule?.prefix && key.startsWith(rule.prefix) && (!rule.suffix || key.endsWith(rule.suffix)))
    );
  }

  function unwrap(item) {
    if (!item || typeof item !== 'object') return null;
    if (item.item?.event && typeof item.item.event === 'object') return item.item.event;
    if (item.event && typeof item.event === 'object') return item.event;
    return item.messageId ? item : null;
  }

  function parse(raw) {
    const events = new Map();
    try {
      let value = JSON.parse(raw);
      if (typeof value === 'string') value = JSON.parse(value);
      if (!value || typeof value !== 'object') return events;
      const direct = !Array.isArray(value) && unwrap(value);
      for (const element of direct ? [value] : Object.values(value)) {
        const event = unwrap(element);
        if (event?.messageId && types.has(event.type)) events.set(String(event.messageId), event);
      }
    } catch { /* Queue values may contain unrelated or malformed data. */ }
    return events;
  }

  function item(event, timestamp, ownership) {
    return {
      parsedValue: event, originalKey: event.event || event.name || event.type || event.messageId,
      eventType: event.type, timestamp, msgId: String(event.messageId), source: 'localStorage',
      ...(ownership && { ownership }),
    };
  }

  function scan(storage, patterns, accept, ownership) {
    const items = Object.create(null);
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!matches(key, patterns)) continue;
      for (const [id, event] of parse(storage.getItem(key))) {
        if (accept(id)) items[id] = item(event, Date.now(), ownership);
      }
    }
    return items;
  }


  function scanUnattributed(storage, patterns) {
    return scan(storage, patterns, () => true, 'unknown');
  }

  function relay(tabId, notify) {
    notify();
  }

  globalThis.RS_QUEUE = { matches, parse, item, scan, scanUnattributed, relay };
})();
