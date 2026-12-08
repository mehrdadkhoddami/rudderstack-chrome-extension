const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const source = name => fs.readFileSync(path.join(root, name), 'utf8');
const run = (context, name) => vm.runInContext(
  source(name).replace(/^import .*?;\r?\n/gm, '').replace(/^export /gm, ''), context, { filename: name });
const runCode = (context, code) => vm.runInContext(code, context);
const listener = () => ({ callbacks: [], addListener(fn) { this.callbacks.push(fn); }, emit(...args) {
  return this.callbacks.map(fn => fn(...args));
} });
const tick = async () => { await settle(); await settle(); };
const event = (messageId, properties = {}) => ({messageId, type:'track', event:messageId, properties});
const endpoint = 'https://receiver.example/beacon/v1/batch';

function sandbox(globals = {}) {
  const context = vm.createContext({ TextEncoder, TextDecoder, URL, Request, Response, Blob, FormData,
    ArrayBuffer, URLSearchParams, ReadableStream, CustomEvent, performance, Date, console, ...globals });
  return context;
}

function worker(storage = new Map(), queued = {}) {
  const onConnect = listener();
  const onBeforeRequest = listener();
  const onCompleted = listener();
  const onErrorOccurred = listener();
  const onMessage = listener();
  const onRemoved = listener();
  const broadcasts = [];
  const onInstalled = listener();
  const panelBehaviors = [];
  const chrome = {
    runtime: { id:'test-extension', onConnect, onMessage, onInstalled, onStartup:listener(),
      getURL: name => 'chrome-extension://test-extension/' + name,
      sendMessage: async message => { broadcasts.push(message); }, getPlatformInfo: async () => ({}) },
    storage: {onChanged:listener(), local:{
      async get(keys) {
        return Object.fromEntries(keys == null ? storage : keys.filter(key => storage.has(key)).map(key => [key,storage.get(key)]));
      },
      async set(values) { for (const [key,value] of Object.entries(values)) storage.set(key, value); },
      async remove(keys) { for (const key of keys) storage.delete(key); },
    }},
    webRequest: {onBeforeRequest,onCompleted,onErrorOccurred},
    tabs: {onRemoved, get: async () => ({active:true}), sendMessage: async () => ({items:queued}), query:async()=>[]},
    sidePanel: { async setPanelBehavior(behavior) { panelBehaviors.push(behavior); } },
  };
  const ctx = sandbox({chrome, setTimeout: () => 1});
  for (const file of ['delivery-state.js', 'event-state.js', 'queue-parser.js', 'history-worker.js', 'network-worker.js', 'background.js']) run(ctx, file);
  function openPort(tabId) {
    const port = {name:'rudderstack-monitor', sender:{tab:{id:tabId},frameId:0,documentId:'tab-' + tabId},
      onMessage:listener(), onDisconnect:listener(), postMessage(){}};
    onConnect.emit(port);
    return port;
  }
  function request(tabId, requestId, startedAt, batch) {
    onBeforeRequest.emit({tabId, requestId, method:'POST', url:endpoint, frameId:0, documentId:'tab-' + tabId,
      timeStamp:startedAt, requestBody:{raw:[{bytes:new TextEncoder().encode(JSON.stringify({batch}))}]}});
  }
  function complete(tabId, requestId, statusCode) {
    onCompleted.emit({tabId, requestId, method:'POST', url:endpoint, timeStamp:Date.now(), statusCode});
  }
  function items(tabId) { return new Map(JSON.parse(storage.get('allItems_' + tabId) || '[]')); }
  function command(type, tabId, details = {}) {
    const sender = { id:chrome.runtime.id, url:chrome.runtime.getURL('sidepanel.html') };
    return new Promise(resolve => onMessage.emit({type,tabId,...details}, sender, resolve));
  }
  return {openPort, request, complete, items, command, broadcasts, onRemoved, onBeforeRequest, onInstalled, panelBehaviors};
}

function page({ tabId=1, shared=new Map(), session=new Map() } = {}) {
  const window = new EventTarget();
  class Storage {
    constructor(map) { this.data=map; }
    get length() { return this.data.size; }
    key(index) { return [...this.data.keys()][index]; }
    getItem(key) { return this.data.get(key) ?? null; }
    setItem(key, value) { this.data.set(String(key), String(value)); }
    removeItem(key) { this.data.delete(key); }
    clear() { this.data.clear(); }
  }
  const localStorage = new Storage(shared);
  const sessionStorage = new Storage(session);
  window.localStorage=localStorage;
  let beaconCalls=0;
  let xhrCalls=0;
  const navigator = { sendBeacon() { beaconCalls++; return false; } };
  const XMLHttpRequest = class extends EventTarget {
    open() {}
    send() { xhrCalls++; this.status = 200; this.dispatchEvent(new Event('loadend')); }
  };
  window.fetch = () => Promise.resolve({status:200,ok:true});
  const messages = [];
  const port = { onMessage:listener(), onDisconnect:listener(), postMessage: m => messages.push(m), disconnect() {} };
  const onMessage = listener();
  const document = {baseURI:'https://site.example/',currentScript:null,createElement:()=>({dataset:{},remove(){}})};
  const timers = new Map();
  let nextTimer = 0;
  let intervals = 0;
  const ctx = sandbox({ window, navigator, XMLHttpRequest, Storage, localStorage, sessionStorage,
    document, setTimeout: fn => { timers.set(++nextTimer,fn); return nextTimer; }, clearTimeout: id => timers.delete(id),
    setInterval: () => ++intervals, clearInterval() {},
    chrome: {runtime:{onMessage,id:'test-extension',getURL:name=>name,connect:()=>port},
      storage:{onChanged:listener(),local:{get:async()=>({})}}} });
  const pageContext = vm.createContext({ window, document, navigator, XMLHttpRequest, Storage,
    Date, performance, TextDecoder, URL, Request, Response, Blob, ArrayBuffer, URLSearchParams, ReadableStream,
    CustomEvent, console });
  document.head = {appendChild(script) {
    document.currentScript=script;
    run(pageContext, script.src);
    document.currentScript=null;
    script.onload();
  }};
  const scripts = JSON.parse(source('manifest.json')).content_scripts;
  for (const script of scripts) {
    const world = script.world === 'MAIN' ? pageContext : ctx;
    for (const file of script.js) run(world, file);
  }
  port.onMessage.emit({type:'captureConfig',tabId,pattern:'/beacon/v1/batch'});
  function get() {
    let resp;
    onMessage.emit({type:'getItems'}, {}, response=>resp=response);
    return Object.keys(resp.items);
  }
  function flush() {
    for (const [id,fn] of [...timers]) {
      timers.delete(id);
      fn();
    }
  }
  return { localStorage, sessionStorage, navigator, XMLHttpRequest, window, messages, get, flush,
    calls:()=>[beaconCalls,xhrCalls], intervals:()=>intervals };
}

module.exports = { assert, source, run, runCode, listener, tick, event, endpoint, sandbox, worker, page };
