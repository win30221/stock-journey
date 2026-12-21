const symbolOrder = new Intl.Collator('zh-Hant', { numeric:true });

function stockSearchText(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, '');
}

export function normaliseStockCatalog(rows = []) {
  const stocks = new Map();
  rows.forEach(row => {
    const symbol = String(row.symbol ?? row.stock_id ?? '').trim().toUpperCase();
    const name = String(row.name ?? row.stock_name ?? '').trim();
    if (!symbol || !name) return;
    const existing = stocks.get(symbol);
    stocks.set(symbol, {
      symbol,
      name,
      type: String(row.type ?? row.securityType ?? existing?.type ?? '').trim() || null,
    });
  });
  return [...stocks.values()].sort((a, b) => symbolOrder.compare(a.symbol, b.symbol));
}

export function mergeStockCatalogs(...catalogs) {
  return normaliseStockCatalog(catalogs.flat());
}

function searchEntry(stock) {
  return { stock, symbol:stockSearchText(stock.symbol), name:stockSearchText(stock.name) };
}

function rankedSuggestions(entries, query, limit) {
  const needle = stockSearchText(query);
  if (!needle) return [];
  const max = Math.max(1, limit);
  // Entries are already in numeric symbol order within each rank.
  const matches = [[], [], [], [], [], []];
  for (const { stock, symbol, name } of entries) {
    const rank = symbol === needle ? 0 : name === needle ? 1
      : symbol.startsWith(needle) ? 2 : name.startsWith(needle) ? 3
      : symbol.includes(needle) ? 4 : name.includes(needle) ? 5 : -1;
    if (rank !== -1 && matches[rank].length < max) matches[rank].push(stock);
  }
  return matches.flat().slice(0, max);
}

export function createStockCatalogIndex(catalog) {
  const bySymbol = new Map(), byName = new Map();
  const entries = catalog.map(searchEntry);
  // Exact lookups preserve the first occurrence, even for an unsorted catalog.
  for (const { stock, symbol, name } of entries) {
    if (!bySymbol.has(symbol)) bySymbol.set(symbol, stock);
    if (!byName.has(name)) byName.set(name, stock);
  }
  entries.sort((a, b) => symbolOrder.compare(a.stock.symbol, b.stock.symbol));
  return {
    resolve(query) {
      const needle = stockSearchText(query);
      return needle ? bySymbol.get(needle) || byName.get(needle) || null : null;
    },
    suggestions(query, limit = 8) {
      return rankedSuggestions(entries, query, limit);
    },
  };
}

export function searchStockCatalog(catalog, query, limit = 8) {
  const entries = catalog.map(searchEntry).sort((a, b) => symbolOrder.compare(a.stock.symbol, b.stock.symbol));
  return rankedSuggestions(entries, query, limit);
}

export function resolveStockQuery(catalog, query) {
  const needle = stockSearchText(query);
  if (!needle) return null;
  return catalog.find(stock => stockSearchText(stock.symbol) === needle)
    || catalog.find(stock => stockSearchText(stock.name) === needle)
    || null;
}
