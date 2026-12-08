globalThis.RS_QUEUE_UPDATES = {
  create({ send }) {
    const staged = new Map();
    const seen = new Set();
    const limit = 500;
    let timer;
    function flush() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (!staged.size) return;
      let timestamp = 0;
      for (const item of staged.values()) timestamp = Math.max(timestamp, item.timestamp);
      const data = Object.fromEntries(staged);
      staged.clear();
      send({ type: 'storageChanged', data, timestamp });
    }
    function notify(data) {
      for (const [id, item] of Object.entries(data)) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (seen.size > limit) seen.delete(seen.values().next().value);
        staged.set(id, item);
        if (staged.size >= limit) flush();
      }
      if (staged.size && !timer) timer = setTimeout(flush, 40);
    }
    return {
      notify, flush,
      start() {},
      cleared() {},
      includeStaged(items) {
        for (const [id, item] of staged) items[id] = item;
      },
    };
  },
};
