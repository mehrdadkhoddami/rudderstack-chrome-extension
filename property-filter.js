// Match property names and project matching rows in the side panel.
(() => {
  function* walkProperties(properties) {
    if (!properties || typeof properties !== 'object') return;

    const pending = [{ node: properties, path: '' }];
    while (pending.length) {
      const { node, path } = pending.pop();
      const isArray = Array.isArray(node);
      for (const [name, value] of Object.entries(node)) {
        const entryPath = isArray ? `${path}[${name}]` : path ? `${path}.${name}` : name;
        const isContainer = value !== null && typeof value === 'object';
        if (isContainer) pending.push({ node: value, path: entryPath });
        if (!isArray) yield { name, value, path: entryPath, isContainer };
      }
    }
  }

  function collectNames(items) {
    const names = new Set();
    for (const item of items) {
      for (const { name } of walkProperties(item.parsedValue?.properties)) names.add(name);
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  function matchingRows(properties, { key, condition, value }) {
    const rows = [];
    const needle = value.toLowerCase();
    for (const entry of walkProperties(properties)) {
      if (entry.name !== key) continue;

      const text = entry.isContainer ? '' : String(entry.value);
      if (condition === 'exists'
          || (!entry.isContainer && (condition === 'equals' ? text === value : text.toLowerCase().includes(needle)))) {
        rows.push([entry.path, entry.value]);
      }
    }
    return rows;
  }

  globalThis.RS_PROPERTY_FILTER = { collectNames, matchingRows };
})();
