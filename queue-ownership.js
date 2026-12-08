(() => {
  const LIMIT = 500;
  function create() {
    const owned = new Set();
    let tabId;
    let injected = false;
    const ownershipKey = () => '__rs_owned_msg_ids';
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
        return RS_QUEUE.scan(localStorage, patterns, id => owned.has(id));
      } catch { return {}; }
    }

    function claim({ value, previous, timestamp = Date.now() }) {

      const items = Object.create(null);
      for (const [id, event] of RS_QUEUE.parse(value)) {

        owned.add(id);
        items[id] = RS_QUEUE.item(event, timestamp);
      }
      if (Object.keys(items).length) saveOwnership();
      return items;
    }

    restoreOwnership();
    function identify() {}
    function setup(inject, update, recover) {
      if (injected) return;
      injected = true;
      inject('storage-monitor.js', {}, () => {
        update();
        recover();
      }, () => { injected = false; });
    }
    return { collect, claim, identify, setup, ready: () => true };
  }
  globalThis.RS_QUEUE_OWNERSHIP = { create };
})();
