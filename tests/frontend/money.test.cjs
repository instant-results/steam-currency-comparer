const assert = require("node:assert/strict");
const fs = require("node:fs");
const {test} = require("node:test");
const {game, parseCsv, storefrontRegistry, allAlternatives} = require("./helpers/fixtures.cjs");
const {setup} = require("./helpers/setup.cjs");

test("shared monetary boundaries and every baseline use half-up rounding", () => {
  const {run} = setup();
  const prices = run("pricesInCurrency");
  for (const {home,amount,quote,baseline,expected} of JSON.parse(fs.readFileSync("tests/money_cases.json","utf8"))) {
    assert.equal(prices.convert(amount, storefrontRegistry[home].currency, quote, baseline), expected);
  }
  let pairs = 0;
  for (const [home, {currency}] of Object.entries(storefrontRegistry)) {
    const places = ["CLP","JPY","KRW","VND"].includes(currency) ? 0 : currency === "KWD" ? 3 : 2;
    for (const other of allAlternatives(home)) {
      // Same inputs as the Decimal oracle in test_money.py, using integer ten-thousandths.
      const numerator = 1999 * (other === "pl" ? 10000 : 37425) * 10 ** places;
      const denominator = 100 * (home === "pl" ? 10000 : 41367);
      const expected = Math.floor(numerator / denominator + 0.5) / 10 ** places;
      const actual = prices.convert(19.99, currency, other === "pl" ? 1 : 3.7425, home === "pl" ? 1 : 4.1367);
      assert.equal(actual, expected);
      assert.equal(prices.format(actual, currency), expected.toFixed(places));
      pairs++;
    }
  }
  assert.equal(pairs, 1332);
  assert.equal(prices.difference(1.02,1.01,"PLN"),0.01);
  assert.equal(prices.percent(1,0,"PLN"),null);
  assert.equal(prices.convert(5e7,"KWD",1e-7,1),5);
});

test("restored comparisons drop floating point residue before filtering and export", () => {
  const {run,get} = setup();
  const item = game("1","Tie");
  item.comparison.home_price = {currency:"PLN",amount:9.38};
  Object.assign(item.comparison.alternatives[0],{original_amount:2.5,rate_to_home:3.752,amount_in_home:2.5*3.752});
  item.comparison.is_fair = false;
  run('items = '+JSON.stringify([item])+'; currentRates = [{currency:"USD",rate_to_pln:3.752}]; pricesInCurrency.restore(items,"pl",currentRates); filter = "fair"; render();');
  assert.equal(get("count-fair").textContent,1);
  const delta = get("rows").children[0].children[3];
  assert.equal(delta.textContent,"0.00 zł");
  assert.equal(delta.children[0].textContent,"0.0%");
  const row = parseCsv(run("buildCsv(false)")).rows[1];
  assert.equal(row.final_price,"2.5");
  assert.equal(row.rate_to_pln,"3.752");
  assert.equal(row.final_price_baseline,"9.38");
  assert.equal(row.baseline_is_cheaper_or_equal,"true");
  for (const key of ["baseline_difference","storefront_difference_baseline","primary_difference_baseline","primary_difference_percent"])
    assert.equal(row[key],"0");
});

test("mixed primary offers reuse server amounts at cross-rate boundaries", () => {
  const {run} = setup();
  const item = game("1","Cross-rate");
  item.comparison.home_price = {region:"de",currency:"EUR",amount:0.51};
  Object.assign(item.comparison.alternatives[0],{original_amount:3,base_amount:3,rate_to_home:1.01/3,amount_in_home:1.01});
  item.best_offers = {us:{status:"available",kind:"package",id:2,price:{amount:1.5,currency:"USD"},amount_in_home:0.51}};
  run('items = '+JSON.stringify([item])+'; showBestOffers = true; primaryOfferMode = "best";');
  const group = run('offerGroup(items[0],"de",["us"])');
  assert.equal(group.comparison.is_fair,true);
  assert.equal(group.comparison.alternatives[0].amount_in_home,0.51);
  const row = parseCsv(run('buildPriceCsv(items,"de",[{currency:"USD",rate_to_pln:1.01},{currency:"EUR",rate_to_pln:3}])')).rows[1];
  assert.equal(row.primary_final_price,"1.5");
  assert.equal(row.primary_final_price_baseline,"0.51");
  assert.equal(row.primary_difference_baseline,"0");
  assert.equal(row.baseline_difference,"-0.5");
});

test("a whole-unit baseline preserves raw Steam prices and stable ties in CSV", () => {
  const {run} = setup();
  const item = game("1","Yen");
  item.default_prices = {jp:{currency:"JPY",amount:100.49}};
  item.comparison.home_price = {region:"jp",currency:"JPY",amount:100};
  item.comparison.alternatives = ["us","de"].map(region => ({
    region,currency:storefrontRegistry[region].currency,original_amount:1,
    rate_to_home:region === "us" ? 100.4 : 99.9,amount_in_home:100
  }));
  run('items = '+JSON.stringify([item]));
  const rows = parseCsv(run('buildPriceCsv(items,"jp",[])')).rows;
  assert.equal(rows[0].final_price,"100.49");
  for (const row of rows) {
    assert.equal(row.final_price_baseline,"100");
    assert.equal(row.baseline_difference,"0");
    assert.equal(row.cheapest_alternative_storefront,"us");
  }
});
