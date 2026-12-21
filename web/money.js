"use strict";

// Prices crossing the API are numbers. Keep BigInt local to conversion so
// snapshots, session storage and exports remain plain JSON data.
function createMoney(storefronts) {
  const digits = new Map(Object.values(storefronts).map(s => [s.currency, s.display_digits ?? 2]));
  const precision = currency => digits.get(currency) ?? 2;
  const formatters = new Map();
  function format(amount, currency) {
    const places = precision(currency);
    if (!formatters.has(places)) formatters.set(places, new Intl.NumberFormat("en-GB", {
      minimumFractionDigits: places, maximumFractionDigits: places
    }));
    return formatters.get(places).format(amount);
  }

  // Parse the decimal digits, including small quotes written in exponent form.
  function decimal(value) {
    const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
    const [integer, fraction = ""] = mantissa.split(".");
    return {value: BigInt(integer + fraction), power: Number(exponent) - fraction.length};
  }

  // Server conversions are authoritative. For local conversions use both
  // original PLN quotes, without an intermediate rounded cross-rate.
  function convert(amount, currency, source = 1, baseline = 1) {
    if (![amount, source, baseline].every(Number.isFinite) || source <= 0 || baseline <= 0) return null;
    const places = precision(currency);
    const a = decimal(Math.abs(amount)), b = decimal(source), c = decimal(baseline);
    const shift = a.power + b.power - c.power + places;
    const numerator = a.value * b.value * 10n ** BigInt(Math.max(0, shift));
    const denominator = c.value * 10n ** BigInt(Math.max(0, -shift));
    const units = (2n * numerator + denominator) / (2n * denominator);
    return units === 0n ? 0 : Math.sign(amount) * Number(units) / 10 ** places;
  }

  // Already-rounded prices are in whole display units. Subtract in those
  // units to keep sorting, signs and CSV deltas free of float residue.
  function difference(home, other, currency) {
    const scale = 10 ** precision(currency);
    return (Math.round(home * scale) - Math.round(other * scale)) / scale;
  }

  function percent(home, other, currency) {
    if (!Number.isFinite(home) || !Number.isFinite(other) || other <= 0) return null;
    const scale = 10 ** precision(currency);
    const reference = Math.round(other * scale);
    return reference ? (Math.round(home * scale) - reference) / reference * 100 : null;
  }

  // Older session snapshots stored unrounded products and a verdict computed
  // from them. Upgrade just those values, using the original quotes if present.
  function restore(items, home, rates) {
    const currency = storefronts[home].currency;
    const scale = 10 ** precision(currency);
    const quotes = new Map(rates.map(rate => [rate.currency, rate.rate_to_pln]));
    quotes.set("PLN", 1);
    function normalize(value, original, code) {
      if (!Number.isFinite(value) || Math.round(value * scale) / scale === value) return value;
      return quotes.has(code) && quotes.has(currency) && Number.isFinite(original)
        ? convert(original, currency, quotes.get(code), quotes.get(currency))
        : convert(value, currency);
    }
    for (const item of items) {
      for (const comparison of [item.comparison, item.best_offer_comparison]) {
        if (!comparison) continue;
        const price = comparison.home_price;
        price.amount = normalize(price.amount);
        for (const alt of comparison.alternatives) {
          alt.amount_in_home = normalize(alt.amount_in_home, alt.original_amount, alt.currency);
        }
        comparison.is_fair = comparison.alternatives.every(alt => price.amount <= alt.amount_in_home);
      }
      for (const offer of Object.values(item.best_offers || {})) {
        if (offer.price) offer.amount_in_home = normalize(offer.amount_in_home, offer.price.amount, offer.price.currency);
      }
    }
  }

  return {format, convert, difference, percent, restore};
}
