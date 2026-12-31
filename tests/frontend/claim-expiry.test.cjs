const assert = require("node:assert/strict");
const {test} = require("node:test");
const {contentText} = require("./helpers/dom.cjs");
const {game, parseCsv, savedCatalogPair} = require("./helpers/fixtures.cjs");
const {creatorSetup, setup, settle} = require("./helpers/setup.cjs");

const deadline = 100000;
const ended = "Offer ended. Recheck prices.";
function claim(country = "pl") {
  const row = game("1", "DLC");
  row.claim_deadlines = {[country]: deadline};
  row.storefront_evidence = {[country]: {offer: {observed_at: deadline - 60}}};
  row.default_prices = {
    pl: {region:"pl", currency:"PLN", amount:10, amount_in_home:10},
    us: {region:"us", currency:"USD", amount:5, amount_in_home:20}
  };
  row.best_offers = {pl:{status:"unavailable"}, us:{status:"unavailable", rate_to_home:4}};
  row.best_offers[country] = {status:"available", kind:"package", id:123, name:"Claim",
    price:{...row.default_prices[country], amount:0}, amount_in_home:0, rate_to_home:country === "pl" ? 1 : 4};
  return row;
}

for (const country of ["pl", "us"]) test(`open row expires only in ${country}, even without another poll`, () => {
  const ctx = creatorSetup();
  ctx.run(`Date.now = () => ${deadline * 1000 - 1};
    items = [${JSON.stringify(claim(country))}];
    lastRequest = {identifier:"example", home:"pl", regions:["us"], order:"priority"};
    showBestOffers = true; primaryOfferMode = "best"; render()`);
  const row = () => ctx.get("rows").children[0];
  assert.match(contentText(row()), /Claim/);
  const timer = ctx.run("claimTimers.get(render).timer");
  assert.equal(ctx.timerDelays.get(timer), 1);
  const requests = ctx.calls.length;
  ctx.run(`Date.now = () => ${deadline * 1000}`);
  // Export can run before a background tab resumes its timers.
  const {rows} = parseCsv(ctx.run("buildCsv(false)"));
  const expired = rows.find(row => row.storefront === country);
  const other = rows.find(row => row.storefront !== country);
  assert.equal(expired.skipped_reason, ended);
  assert.equal(expired.skipped_storefront, country);
  assert.equal(expired.best_offer_status, "expired");
  assert.equal(other.skipped_reason, "");
  assert.equal(other.final_price, country === "pl" ? "5" : "10");
  for (const key of ["final_price","base_price","best_offer_final_price","primary_final_price"]) {
    assert.equal(expired[key], "");
  }
  for (const record of rows) {
    for (const key of ["baseline_is_cheaper_or_equal","baseline_difference","primary_difference_baseline",
      "best_offer_difference_baseline","cheapest_alternative_storefront"]) assert.equal(record[key], "");
  }
  ctx.timers.get(timer)();
  const expiredColumn = country === "pl" ? 1 : 2;
  for (const mode of ["", "showBestOffers = false", "showBestOffers = true; primaryOfferMode = 'game'"]) {
    ctx.run(mode + "; render()");
    assert.equal(contentText(row().children[expiredColumn]).trim(), ended);
    assert.match(contentText(row().children[3 - expiredColumn]), country === "pl" ? /20\.00/ : /10\.00/);
    assert.doesNotMatch(contentText(row()), /Claim|Cheaper|Pricier|Same price/);
    assert.equal(ctx.get("count-skipped").textContent, 1);
  }
  assert.equal(ctx.calls.length, requests);
  assert.equal(ctx.run("claimTimers.size"), 0);
  assert.equal(ctx.run(`items[0].storefront_evidence.${country}.offer.observed_at`), deadline - 60);
});

for (const kind of ["developer", "publisher"]) test(`${kind} restore expires claims before counts and rendering`, async () => {
  const saved = savedCatalogPair(kind);
  saved.results[0] = claim();
  const ctx = creatorSetup({[`polisher-${kind}-job`]:JSON.stringify(saved)}, kind);
  ctx.get("creators-tab").listeners.click();
  await settle();
  assert.equal(ctx.get("creator-count-skipped").textContent, 1);
  assert.match(contentText(ctx.body()), /Offer ended\. Recheck prices\./);
  assert.doesNotMatch(contentText(ctx.body()), /Claim/);
  assert.ok(ctx.calls.every(call => !call.path.includes("jobs")));
});

test("wishlist restore and card view keep other prices and tolerate old snapshots", () => {
  const request = {identifier:"example", home:"pl", regions:["us"], order:"priority"};
  const saved = {id:"a".repeat(32), token:"b".repeat(43), request,
    displayed:{request, data:{state:"complete", items:[claim(), game("2","Older result")], rates:[]}}};
  const ctx = setup({}, {
    sessionStorage:{getItem:key => key === "polisher-job" ? JSON.stringify(saved) : null, setItem() {}},
    window:{matchMedia:() => ({matches:true, addEventListener(){}})}
  });
  const [expired, older] = ctx.get("rows").children;
  assert.match(contentText(expired.children[1]), /Offer ended\. Recheck prices\./);
  assert.match(contentText(expired.children[2]), /20\.00/);
  assert.equal(expired.classList.contains("uncompared-card"), false);
  assert.match(contentText(older), /Older result/);
  assert.equal(ctx.run("items[1].storefront_evidence"), undefined);
});

test("a remaining paired offer is selectable without restoring the expired comparison", () => {
  const ctx = setup();
  const row = claim();
  row.best_offers.us = {status:"available", kind:"package", id:24, name:"Other package",
    price:{amount:4, currency:"USD"}, amount_in_home:16, rate_to_home:4};
  delete row.default_prices;
  ctx.run(`items = [${JSON.stringify(row)}]; showBestOffers = true; primaryOfferMode = "best"; render()`);
  const tr = ctx.get("rows").children[0];
  assert.match(contentText(tr.children[1]), /Offer ended\. Recheck prices\./);
  assert.match(contentText(tr.children[2]), /Other package/);
  assert.match(contentText(tr.children[2]), /20\.00/);
  const {rows} = parseCsv(ctx.run('buildCsv(false)'));
  assert.equal(rows[1].primary_final_price, "4");
  assert.equal(rows[1].primary_difference_baseline, "");
  assert.equal(rows[0].primary_final_price, "");
});

for (const matched of [true, false]) test(`sale expiry preserves independent game prices (matched = ${matched})`, () => {
  const ctx = creatorSetup();
  const row = claim();
  delete row.claim_deadlines;
  row.offer_deadlines = {pl: deadline};
  if (matched) row.price_deadlines = {pl: deadline};
  row.best_offers.pl.name = "Sale package";
  row.best_offers.pl.price.amount = row.best_offers.pl.amount_in_home = matched ? 10 : 8;
  ctx.run(`Date.now = () => ${deadline * 1000 - 1};
    items = [${JSON.stringify(row)}];
    lastRequest = {identifier:"example", home:"pl", regions:["us"], order:"priority"};
    showBestOffers = true; primaryOfferMode = "best"; render()`);
  const timer = ctx.run("claimTimers.get(render).timer");
  const requests = ctx.calls.length;
  assert.equal(ctx.timerDelays.get(timer), 1);
  ctx.run(`Date.now = () => ${deadline * 1000}`);
  const {rows} = parseCsv(ctx.run("buildCsv(false)"));
  assert.equal(rows[0].best_offer_status, "expired");
  assert.equal(rows[0].best_offer_final_price, "");
  assert.equal(rows[0].final_price, matched ? "" : "10");
  assert.equal(rows[0].primary_final_price, matched ? "" : "10");
  assert.equal(rows[0].skipped_reason, matched ? ended : "");
  assert.equal(rows[1].final_price, "5");
  ctx.timers.get(timer)();
  const rendered = ctx.get("rows").children[0];
  assert.doesNotMatch(contentText(rendered), /Sale package/);
  assert.match(contentText(rendered.children[1]), matched ? /Offer ended/ : /10\.00/);
  assert.equal(ctx.get("count-skipped").textContent, matched ? 1 : 0);
  assert.equal(ctx.calls.length, requests);
});

test("a trial and optional package can end without erasing a free listing or a paid quote", () => {
  const ctx = setup();
  const row = claim();
  delete row.claim_deadlines;
  delete row.default_prices.pl;
  row.comparison = null;
  row.offer_deadlines = {pl:deadline};
  row.play_deadlines = {us:deadline};
  row.storefront_status = {
    pl:{game:{pricing:"free_listing"},offer:{pricing:"priced",promotion:"sale"}},
    us:{game:{pricing:"priced"},play_access:"temporary_play"}
  };
  ctx.run("items = [" + JSON.stringify(row) + "]");
  const current = ctx.run("currentPrices(items[0], " + deadline * 1000 + ")");
  assert.equal(current.recheck_regions, undefined);
  assert.equal(current.storefront_status.us.play_access, "unknown");
  assert.equal(current.default_prices.us.amount, 5);
  assert.equal(current.storefront_status.pl.game.pricing, "free_listing");
  assert.equal(current.storefront_status.pl.offer.reason, "expired");
  assert.equal(ctx.run("items[0].storefront_status.pl.offer.promotion"), "sale");
});
