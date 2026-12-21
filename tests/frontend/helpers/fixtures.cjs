const assert = require("node:assert/strict");
const fs = require("node:fs");

const game = (id, name) => ({app_id:id, name, developers:["Test developer"], publishers:["Test publisher", "Co-publisher"], comparison:{home_price:{amount:10}, alternatives:[{region:"us", original_amount:5, currency:"USD", rate_to_home:4, amount_in_home:20}], is_fair:true}});
const skipped = (id, category) => ({app_id:id, name:id, skipped:{category, reason:category}});

// Parse quoted fields, including embedded commas, quotes, and line breaks.
function parseCsv(csv) {
  assert.ok(csv.startsWith("\uFEFF"));
  const text = csv.slice(1), rows = []; let row = [], offset = 0;
  for (const match of text.matchAll(/"((?:[^"]|"")*)"(,|\r\n)/g)) {
    assert.equal(match.index, offset);
    offset += match[0].length;
    row.push(match[1].replaceAll('""', '"'));
    if (match[2] === "\r\n") { rows.push(row); row = []; }
  }
  assert.equal(offset, text.length);
  const headers = rows.shift();
  assert.equal(new Set(headers).size, headers.length);
  for (const values of rows) assert.equal(values.length, headers.length);
  return {headers, rows: rows.map(values => Object.fromEntries(headers.map((name, i) => [name, values[i]])))};
}

const librarySnapshot = (items, state = "complete", extra = {}) => ({items, state, total:items.length, home:"pl", rates:[], warnings:[], message:"Checked owned games.", ...extra});
const savedLibrary = (items, extra = {}) => ({items, request:{identifier:"76561198000000000",home:"pl",regions:["us"],order:"name"},
  rates:[],home:"pl",state:"complete", ...extra});

const wishlistSnapshot = (state = "complete", extra = {}) => ({...librarySnapshot([game("1", "Example game")], state), profile:"example", ...extra});
const savedWishlist = (identifier = "76561198000000000") => JSON.stringify({id:"w".repeat(32),token:"t".repeat(43),
  request:{identifier,home:"gb",regions:["us"],order:"date_added"}});

function savedCatalogPair(kind) {
  const second = {id:kind+'-'+'f'.repeat(24),name:"Other studio",selector:{kind,name:"Other studio"}};
  return {home:"pl",regions:["us"],request:{mode:"products"},featuredIds:["studio"],creators:[second],
    catalogs:[{id:"studio",products:[{app_id:"1",name:"Shared"},{app_id:"2",name:"Exclusive"}],nextStart:25,hasMore:true},
      {id:second.id,products:[{app_id:"1",name:"Shared"},{app_id:"3",name:"Other"}],nextStart:25,hasMore:true}],
    results:[game("1","Shared"),game("2","Exclusive"),game("3","Other")],rates:[],
    catalogSources:[{id:"a".repeat(32),token:"b".repeat(43)}]};
}

function filteredCatalogFixture(kind) {
  const saved = savedCatalogPair(kind);
  saved.catalogs[0].total = 25;
  const fair = game("1", "Zebra"), expensive = game("2", "Pricier title"), discounts = game("4", "Alpha");
  expensive.comparison.home_price.amount = 30; expensive.comparison.is_fair = false;
  fair.comparison.home_price.discount_percent = 0; fair.comparison.alternatives[0].discount_percent = 0;
  discounts.comparison.home_price.discount_percent = 25; discounts.comparison.alternatives[0].discount_percent = 0;
  saved.results = [fair, expensive, discounts, skipped("3", "request_failure"), skipped("6", "app_unavailable")];
  saved.catalogs[0].products = [fair, expensive, discounts, {app_id:"6", name:"Unavailable"}].map(({app_id,name}) => ({app_id,name}));
  saved.catalogs[1].products = [{app_id:"1",name:"Zebra"},{app_id:"3",name:"Failed"},{app_id:"5",name:"Pending"}];
  return saved;
}

const offerFixture = () => {
  const item = game("330020", "Children of Morta");
  item.comparison.home_price.amount = 79.99;
  item.comparison.home_price.base_amount = 100;
  Object.assign(item.comparison.alternatives[0], {original_amount:25,amount_in_home:100,base_amount:50});
  item.best_offers = {
    pl:{status:"available",kind:"bundle",id:22978,name:"Complete Edition",source:"live",currency_basis:"requested storefront",price:{region:"pl",currency:"PLN",amount:19.99,base_amount:null,discount_percent:null}},
    us:{status:"available",kind:"package",id:123,name:"Base game",source:"cache",price:{region:"us",currency:"USD",amount:5,base_amount:10,discount_percent:50}}
  };
  item.best_offer_comparison = {home_price:item.best_offers.pl.price,alternatives:[{region:"us",currency:"USD",original_amount:5,rate_to_home:4,amount_in_home:20}],is_fair:true};
  return item;
};

const switchedWishlist = (state = "complete", extra = {}) => wishlistSnapshot(state, {
  home:"gb", regions:["us"], items:[game("1", "Updated game")], rates:[{currency:"GBP",rate_to_pln:5,cache_status:"cache"}], ...extra});

const storefrontRegistry = JSON.parse(fs.readFileSync("steam_price_polisher/storefronts.json", "utf8"));
const allAlternatives = home => Object.keys(storefrontRegistry).filter(region => region !== home);
function manyCurrencyGame(home = "pl", regions = allAlternatives(home), id = "1") {
  const row = game(id, "Many-currency example");
  row.comparison.home_price = {region:home,currency:storefrontRegistry[home].currency,amount:100,base_amount:200,discount_percent:50};
  row.comparison.alternatives = regions.map((region,index) => ({region,currency:storefrontRegistry[region].currency,original_amount:index+1,amount_in_home:index+1,rate_to_home:1,base_amount:2*(index+1),discount_percent:50}));
  row.comparison.is_fair = false;
  row.best_offers = Object.fromEntries([home,...regions].map(region => [region,{status:"available",kind:"package",id:101,name:`Offer ${region.toUpperCase()}`,source:"cache",price:{region,currency:storefrontRegistry[region].currency,amount:1,base_amount:2,discount_percent:50},amount_in_home:1}]));
  row.best_offer_comparison = JSON.parse(JSON.stringify(row.comparison));
  return row;
}

module.exports = {
  game, skipped, parseCsv, librarySnapshot, savedLibrary, wishlistSnapshot,
  savedWishlist, savedCatalogPair, filteredCatalogFixture, offerFixture,
  switchedWishlist, storefrontRegistry, allAlternatives, manyCurrencyGame,
};
