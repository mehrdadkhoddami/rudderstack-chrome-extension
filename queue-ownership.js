(() => {
  const LIMIT = 500;
  function create() {
    const owned = new Set();
    let tabId;
    const ownershipKey = () => tabId === undefined ? null : '__rs_owned_msg_ids_' + tabId;
    function restoreOwnership() {
      const key = ownershipKey();
      if (!key) return;
      try {
        const ids = JSON.parse(sessionStorage.getItem(key) || '[]');
        if (Array.isArray(ids)) ids.slice(-LIMIT).forEach(id => owned.add(String(id)));
      } catch { /* Storage can be disabled. */ }
    }

    function saveOwnership() {
      while (owned.size > LIMIT) owned.delete(owned.values().next().value);
      const key = ownershipKey();
      if (!key) return;
      try { sessionStorage.setItem(key, JSON.stringify([...owned])); }
      catch { /* Current document still tracks ownership. */ }
    }


    function collect(patterns) {
      if (!owned.size) return {};
      try {
        return RS_QUEUE.scan(localStorage, patterns, id => owned.has(id), 'document');
      } catch { return {}; }
    }

    function claim({ value, previous, timestamp = Date.now() }) {
      const before = RS_QUEUE.parse(previous);
      const items = Object.create(null);
      for (const [id, event] of RS_QUEUE.parse(value)) {
        if (before.has(id)) continue;
        owned.add(id);
        items[id] = RS_QUEUE.item(event, timestamp, 'document');
      }
      if (Object.keys(items).length) saveOwnership();
      return items;
    }

    function identify(id) {
      if (tabId === id) return;
      tabId = id;
      restoreOwnership();
    }
    function setup() {}
    return { collect, claim, identify, setup, ready: () => tabId !== undefined };
  }
  globalThis.RS_QUEUE_OWNERSHIP = { create };
})();
