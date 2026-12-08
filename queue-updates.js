globalThis.RS_QUEUE_UPDATES = {
  create({ send, recover }) {
    function notify(data, timestamp) {
      if (Object.keys(data).length) send({ type: 'storageChanged', data, timestamp });
    }
    return {
      notify,
      start() { setInterval(recover, 1000); },
      cleared() { recover(); },
      flush() {},
      includeStaged() {},
    };
  },
};
