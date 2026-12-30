"use strict";

// Keep the full matrix separate from mutable, filtered wishlist rows. A bad
// quote anywhere must fail before the first view, not on a later currency edit.
function readWelcomeSnapshot(data, stores) {
  const positive = n => Number.isFinite(n) && n > 0;
  const validPrice = p => positive(p?.amount) && positive(p.base_amount) && p.amount <= p.base_amount
    && Number.isInteger(p.discount_percent) && p.discount_percent >= 0 && p.discount_percent <= 100;
  const validCredits = names => Array.isArray(names) && names.every(name => typeof name === "string");
  if (data?.version !== 1 || data.kind !== "illustrative" || !/^\d{4}-\d{2}-\d{2}$/.test(data.prepared_on)
      || !Number.isFinite(Date.parse(data.prepared_on)) || data.rates_to_pln?.PLN !== 1
      || !Object.values(stores).every(store => positive(data.rates_to_pln[store.currency]))
      || !Array.isArray(data.games) || data.games.length !== 7
      || !data.games.every(game => typeof game?.app_id === "string" && /^[1-9]\d{0,9}$/.test(game.app_id)
        && typeof game.name === "string" && game.name.trim()
        && validCredits(game.developers) && validCredits(game.publishers)
        && Object.keys(stores).every(region => validPrice(game.prices?.[region])))
      || new Set(data.games.map(game => game.app_id)).size !== data.games.length) {
    throw new Error("Invalid welcome snapshot");
  }
  return data;
}

function welcomeComparison(snapshot, {home, regions, order}, stores, money) {
  const quotes = snapshot.rates_to_pln, currency = stores[home].currency;
  const source = "Illustrative example";
  const rates = [home, ...regions].map(region => stores[region].currency)
    .filter(code => code !== "PLN")
    .map(code => ({currency: code, rate_to_pln: quotes[code], prepared_on: snapshot.prepared_on,
      source, cache_status: "example"}));
  const items = snapshot.games.map(({prices, ...game}) => {
    const home_price = {...prices[home], region: home, currency, source};
    const alternatives = regions.map(region => {
      const code = stores[region].currency, price = prices[region];
      return {...price, region, currency: code, source, original_amount: price.amount,
        rate_to_home: quotes[code] / quotes[currency],
        base_amount_in_home: money.convert(price.base_amount, currency, quotes[code], quotes[currency]),
        amount_in_home: money.convert(price.amount, currency, quotes[code], quotes[currency])};
    });
    const comparison = {app_id: game.app_id, name: game.name, home_price, alternatives,
      is_fair: alternatives.every(alt => home_price.amount <= alt.amount_in_home)};
    return {...game, comparison, illustrative: true, source_summary: source, live_requests: 0};
  });
  if (order === "name") items.sort((a, b) => a.name.localeCompare(b.name));
  if (order === "price") items.sort((a, b) => a.comparison.home_price.amount - b.comparison.home_price.amount);
  if (order === "discount") items.sort((a, b) => b.comparison.home_price.discount_percent - a.comparison.home_price.discount_percent);
  items.forEach((item, index) => { item.index = index + 1; });
  return {state: "complete", total: items.length, items, rates};
}
