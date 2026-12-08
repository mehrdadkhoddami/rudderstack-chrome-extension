// Runs in the page world, where the RudderStack SDK calls browser APIs.
(() => {
  const script = document.currentScript;
  if (window.__rsInterceptorInjected) return;
  window.__rsInterceptorInjected = true;

  let pattern = script?.dataset.pattern || '/beacon/v1/batch';
  let debug = script?.dataset.debug === 'true';
  const pageId = Math.random().toString(36).slice(2);
  let sequence = 0;
  const warn = (message, error) => { if (debug) console.warn('[RS interceptor]', message, error); };

  function dispatch(type, detail) {
    try { window.dispatchEvent(new CustomEvent(type, { detail })); }
    catch (error) { warn('Capture notification failed', error); }
  }

  window.addEventListener('__rs_update_pattern', ({ detail }) => {
    if (typeof detail?.pattern === 'string' && detail.pattern) pattern = detail.pattern;
    if (typeof detail?.debug === 'boolean') debug = detail.debug;
  });
  window.addEventListener('__rs_update_debug', ({ detail }) => {
    if (typeof detail?.debug === 'boolean') debug = detail.debug;
  });
  window.addEventListener('__rs_hook_query', () => dispatch('__rs_hook_ready', { hook: 'network' }));
  dispatch('__rs_hook_ready', { hook: 'network' });

  function makeRequest(url) {
    const startedAt = performance.timeOrigin + performance.now();
    return { url, requestId: 'rsreq_' + pageId + '_' + (++sequence), startedAt };
  }

  function publishBatch(text, request, sourceType) {
    try {
      const parsed = JSON.parse(text);
      const batch = Array.isArray(parsed?.batch) ? parsed.batch
        : Array.isArray(parsed) && parsed[0]?.messageId ? parsed : null;
      if (batch?.length) {
        dispatch('__rs_batch_captured', { ...request, batch, sourceType, timestamp: Date.now() });
      }
    } catch (error) { warn('Could not decode the batch body', error.message); }
  }

  function publishResult(request, status, ok, error = null, responseType) {
    dispatch('__rs_batch_result', { ...request, status, ok, error, responseType, timestamp: Date.now() });
  }

  function readBody(body, request, source) {
    if (typeof body === 'string') publishBatch(body, request, source);
    else if (body instanceof Blob) {
      body.text().then(text => publishBatch(text, request, source)).catch(error => warn('Blob read failed', error));
    } else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      publishBatch(new TextDecoder().decode(body), request, source);
    } else if (body instanceof URLSearchParams) {
      publishBatch(body.toString(), request, source);
    }
  }

  function matchURL(value) {
    if (typeof value !== 'string' && !(value instanceof URL)) return null;
    const url = new URL(value, document.baseURI);
    url.hash = '';
    return url.href.includes(pattern) ? url.href : null;
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') window.fetch = function (input, init) {
    let request;
    let forwarded = init;
    let parseBody;
    try {
      const isRequest = input instanceof Request;
      const method = init?.method || (isRequest ? input.method : 'GET');
      const url = typeof method === 'string' && method.toUpperCase() === 'POST'
        && matchURL(isRequest ? input.url : input);
      if (url) {
        request = makeRequest(url);
        const body = init?.body;
        if (body != null) {
          if (body instanceof ReadableStream) {
            // Preserve inherited RequestInit fields and native validation.
            const options = Object.create(init);
            const [browserBody, captureBody] = body.tee();
            Object.defineProperty(options, 'body', { value: browserBody });
            forwarded = options;
            parseBody = () => new Response(captureBody).text()
              .then(text => publishBatch(text, request, 'fetch')).catch(error => warn('Stream read failed', error));
          } else parseBody = () => readBody(body, request, 'fetch');
        } else if (isRequest) {
          const copy = input.clone();
          parseBody = () => copy.text()
            .then(text => publishBatch(text, request, 'fetch')).catch(error => warn('Request read failed', error));
        }
      }
    } catch (error) { warn('Could not observe fetch', error); }

    let result;
    try { result = Reflect.apply(originalFetch, this, arguments.length > 1 ? [input, forwarded] : arguments); }
    catch (error) {
      if (request) publishResult(request, 0, false, error?.message || String(error));
      throw error;
    }
    if (request) {
      try {
        parseBody?.();
        result.then(
          response => {
            publishResult(request, response.status, response.ok, null, response.type);
          },
          error => publishResult(request, 0, false, error?.message || String(error)),
        );
      } catch (error) { warn('Could not observe fetch result', error); }
    }
    return result;
  };

  const originalBeacon = navigator.sendBeacon;
  if (typeof originalBeacon === 'function') navigator.sendBeacon = function (url, body) {
    let request;
    try {
      const matched = matchURL(url);
      if (matched) request = makeRequest(matched);
    } catch (error) { warn('Could not observe sendBeacon', error); }
    const queued = Reflect.apply(originalBeacon, this, arguments);
    if (request) {
      try { readBody(body, request, 'sendBeacon'); }
      catch (error) { warn('Could not observe sendBeacon body', error); }
      if (!queued) publishResult(request, 0, false, 'sendBeacon rejected the payload');
    }
    return queued;
  };

  if (typeof XMLHttpRequest === 'undefined') return;
  const requests = new WeakMap();
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    const result = Reflect.apply(originalOpen, this, arguments);
    requests.set(this, { method, url });
    return result;
  };

  XMLHttpRequest.prototype.send = function (body) {
    let request;
    const details = requests.get(this);
    const observe = () => {
      if (typeof details?.method !== 'string' || details.method.toUpperCase() !== 'POST') return;
      const url = matchURL(details.url);
      if (url) request = makeRequest(url);
    };
    try { observe(); } catch (error) { warn('Could not observe XMLHttpRequest', error); }
    const onEnd = () => {
      const status = this.status;
      publishResult(request, status, status >= 200 && status < 300,
        status === 0 ? 'Network error or aborted' : null);
    };
    let listening = false;
    if (request) {
      try {
        this.addEventListener('loadend', onEnd, { once: true });
        listening = true;
        readBody(body, request, 'xhr');
      } catch (error) { warn('Could not read XMLHttpRequest body', error); }
    }
    try { return Reflect.apply(originalSend, this, arguments); }
    catch (error) {
      if (listening) this.removeEventListener('loadend', onEnd);
      if (request) publishResult(request, 0, false, error?.message || String(error));
      throw error;
    }
  };
})();
