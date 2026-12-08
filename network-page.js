(() => {
  let injected = false;
  function setup(inject, config, update) {
    if (injected) return;
    injected = true;
    inject('interceptor.js', config, update, () => { injected = false; });
  }
  globalThis.RS_NETWORK_PAGE = { setup };
})();
