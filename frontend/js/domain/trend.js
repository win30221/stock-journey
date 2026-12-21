import { splitFactor, splitAdjustedPrice } from './splits.js';
import { ACQUISITIONS } from '../lib/constants.js';
import { calculateTransactionCost } from './portfolio.js';
import { calculateDividendReceipts } from './dividends.js';

export function calculateTrendHistory({ transactions, marketCaches, dateBasis, asOfDate }) {
  if (!transactions.length) return [];
  const first = transactions.reduce((date, row) => row.date < date ? row.date : date, transactions[0].date);
  if (first > asOfDate) return [];

  // Preserve the original order of same-day purchases and of missing symbols.
  const positions = new Map();
  const transactionsByDate = new Map();
  for (const row of transactions) {
    if (!positions.has(row.symbol)) {
      positions.set(row.symbol, {
        symbol:row.symbol, firstDate:row.date, quantity:0, cache:null, prices:[], cursor:0, close:null,
      });
    }
    const position = positions.get(row.symbol);
    if (row.date < position.firstDate) position.firstDate = row.date;
    if (!transactionsByDate.has(row.date)) transactionsByDate.set(row.date, []);
    transactionsByDate.get(row.date).push(row);
  }

  const dates = new Set(transactionsByDate.keys());
  const caches = marketCaches.filter(cache => positions.has(cache.symbol));
  const splitsByDate = new Map();
  for (const cache of caches) {
    positions.get(cache.symbol).cache = cache;
    for (const event of cache.splits || []) {
      if (!splitsByDate.has(event.date)) splitsByDate.set(event.date, []);
      splitsByDate.get(event.date).push({ ...event, symbol:cache.symbol });
      dates.add(event.date);
    }
  }
  for (const position of positions.values()) {
    for (const price of position.cache?.prices || []) {
      const close = Number(price.close);
      if (!(price.date >= first && price.date <= asOfDate) || !Number.isFinite(close) || close <= 0) continue;
      position.prices.push(price);
      dates.add(price.date);
    }
    position.prices.sort((a, b) => a.date.localeCompare(b.date));
  }
  const dividends = new Map();
  for (const row of calculateDividendReceipts({ transactions, marketCaches:caches, dateBasis })) {
    dividends.set(row.basis, (dividends.get(row.basis) || 0) + row.amount);
    dates.add(row.basis);
  }

  const bookValues = Object.fromEntries([...positions.keys()].map(symbol => [symbol, 0]));
  let cost = 0, external = 0, reinvested = 0;
  // Announced future payments must not extend the history beyond today.
  const timeline = [...dates].filter(date => date >= first && date <= asOfDate).sort();
  return timeline.map((date, index) => {
    const splits = splitsByDate.get(date) || [];
    if (splits.length) {
      // A split affects earlier shares and stale quotes, never same-day trades.
      for (const symbol of new Set(splits.map(event => event.symbol))) {
        const position = positions.get(symbol);
        position.quantity *= splitFactor(position.cache.splits, timeline[index - 1] || first, date);
        const previous = position.prices[position.cursor - 1];
        if (previous) position.close = splitAdjustedPrice(previous, position.cache.splits, date);
      }
    }

    let dailyInvest = 0, dailyReinvest = 0;
    const events = [];
    for (const transaction of transactionsByDate.get(date) || []) {
      const position = positions.get(transaction.symbol);
      const amount = calculateTransactionCost(transaction);
      position.quantity += Number(transaction.quantity);
      bookValues[transaction.symbol] += amount;
      if (['MANUAL_BUY', 'RECURRING_INVESTMENT'].includes(transaction.acquisitionType)) {
        external += amount;
        dailyInvest += amount;
      }
      if (transaction.acquisitionType === 'DIVIDEND_REINVESTMENT') {
        reinvested += amount;
        dailyReinvest += amount;
      }
      events.push({
        type:transaction.acquisitionType,
        label:ACQUISITIONS[transaction.acquisitionType],
        symbol:transaction.symbol,
        quantity:Number(transaction.quantity),
        amount,
        isNew:position.firstDate === date,
      });
    }
    if (events.length) cost = Object.values(bookValues).reduce((sum, value) => sum + value, 0);

    let market = 0;
    const missing = [];
    for (const position of positions.values()) {
      while (position.prices[position.cursor]?.date === date) {
        position.close = Number(position.prices[position.cursor++].close);
      }
      if (!position.quantity) continue;
      if (position.close !== null) {
        market += position.quantity * position.close;
      } else {
        missing.push(position.symbol);
        market += bookValues[position.symbol];
      }
    }
    return {
      date, market, cost, external, reinvested, dailyInvest, dailyReinvest,
      splits,
      dividends:dividends.get(date) || 0,
      missing,
      estimated:missing.length > 0,
      transactions:events.length,
      events,
    };
  });
}

export function aggregateTrendMonths(daily) {
  const months = new Map();
  for (const row of daily) {
    const key = row.date.slice(0, 7), previous = months.get(key);
    months.set(key, {
      ...row,
      dailyInvest:(previous?.dailyInvest || 0) + row.dailyInvest,
      dailyReinvest:(previous?.dailyReinvest || 0) + row.dailyReinvest,
      dividends:(previous?.dividends || 0) + row.dividends,
      missing:[...new Set([...(previous?.missing || []), ...row.missing])],
      estimated:Boolean(previous?.estimated || row.estimated),
      transactions:(previous?.transactions || 0) + row.transactions,
      events:[...(previous?.events || []), ...row.events],
      splits:[...(previous?.splits || []), ...(row.splits || [])],
      milestones:[],
    });
  }
  return [...months.values()];
}

// Keep only the current dataset. Source arrays are replaced after every data write.
export function memoizeLatest(compute) {
  let previousKeys = null, value;
  return (...keys) => {
    if (!previousKeys || keys.length !== previousKeys.length || keys.some((key,index) => key !== previousKeys[index])) {
      value = compute(...keys);
      previousKeys = keys;
    }
    return value;
  };
}
