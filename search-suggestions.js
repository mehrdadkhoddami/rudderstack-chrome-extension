// Shared by the event search and property filter.
(() => {
  const MAX_SUGGESTIONS = 12;

  function suggestNames(names, input) {
    const query = input.trim().toLowerCase();
    const prefixes = [];
    const substrings = [];
    for (const name of names) {
      const text = name.toLowerCase();
      if (text.startsWith(query)) prefixes.push(name);
      else if (text.includes(query) && substrings.length < MAX_SUGGESTIONS) substrings.push(name);
      if (prefixes.length === MAX_SUGGESTIONS) break;
    }
    return [...prefixes, ...substrings].slice(0, MAX_SUGGESTIONS);
  }

  function eventName({ parsedValue }) {
    for (const value of [parsedValue?.event, parsedValue?.name]) {
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  }

  function collectEventNames(items) {
    const names = new Set();
    for (const item of items) {
      const name = eventName(item);
      if (name) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  globalThis.RS_SEARCH_SUGGESTIONS = { suggestNames, eventName, collectEventNames };
})();
