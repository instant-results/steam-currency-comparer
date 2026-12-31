const assert = require("node:assert/strict");
const {test} = require("node:test");
const {
  findRemovalButton, descendants, catalogSortButtons, findCatalogRemoveButton,
  contentText,
} = require("./helpers/dom.cjs");
const {
  game, skipped, parseCsv, savedCatalogPair, filteredCatalogFixture, offerFixture,
} = require("./helpers/fixtures.cjs");
const { pageHtml, settle, creatorSetup, expireRemoval, chooseCurrencies } = require("./helpers/setup.cjs");

for (const kind of ["developer", "publisher"]) test(`${kind} combines filters and loaded title search with unique global counts`, async () => {
  const key = `polisher-${kind}-job`;
  const ctx = creatorSetup({[key]: JSON.stringify(filteredCatalogFixture(kind))}, kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  const calls = ctx.calls.length;
  const ids = () => ctx.get("creator-groups").children.map(group =>
    descendants(group).filter(el => el.tagName === "tr" && el.dataset.appId).map(row => row.dataset.appId));
  const select = name => ctx.get("creator-filter-" + name).listeners.click();
  const search = descendants(ctx.get("creator-columns-head")).find(el => el.type === "search");
  const stats = () => contentText(ctx.group().children[0].children[1]);
  const initial = stats();
  assert.equal(ctx.get("creator-count-total").textContent, 6);
  assert.equal(ctx.get("creator-count-skipped").textContent, 2);
  assert.equal(ctx.get("creator-products-only").textContent, 1);
  select("fair");
  select("discounts");
  assert.deepEqual(ids(), [["4"], []]);
  assert.equal(ctx.get("creator-count-total").textContent, 1);
  assert.equal(ctx.get("creator-count-same").textContent, 1);
  select("skipped");
  assert.equal(ctx.get("creator-filter-discounts").disabled, true);
  assert.deepEqual(ids(), [["6"], ["3"]]);
  ctx.get("creator-availability-only").listeners.click();
  assert.deepEqual(ids(), [["6"], []]);
  ctx.get("creator-availability-hide").listeners.click();
  select("fair");
  assert.equal(ctx.get("creator-filter-discounts").attributes["aria-pressed"], "true");
  select("same");
  search.value = "zEBra";
  search.listeners.input();
  assert.deepEqual(ids(), [["1"], ["1"]]);
  assert.equal(ctx.get("creator-count-total").textContent, 1);
  assert.equal(stats(), initial);
  assert.equal(ctx.calls.length, calls);
  const restored = creatorSetup({[key]:ctx.storage.get(key)}, kind);
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-availability-hide").attributes["aria-pressed"], "true");
  assert.equal(restored.get("creator-filter-same").attributes["aria-pressed"], "true");
  assert.equal(descendants(restored.get("creator-columns-head")).find(el => el.type === "search").value, "zEBra");
});

for (const kind of ["developer", "publisher"]) test(`${kind} filters each group without altering statistics, CSV, membership or starting requests`, async () => {
  const ctx = creatorSetup({[`polisher-${kind}-job`]:JSON.stringify(filteredCatalogFixture(kind))}, kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  const bodies = () => ctx.get("creator-groups").children.map(group => group.children[1].children[0].children[0].children[2]);
  const ids = () => bodies().map(body => body.children.map(row => row.dataset.appId));
  const summary = () => ctx.get("creator-groups").children.map(group => descendants(group.children[0].children[1]).map(el => el.textContent || "").join("|"));
  const statistics = summary(), count = ctx.calls.length;
  const expected = {all:[["1","2","4","6"],["1","3","5"]], fair:[["1","4"],["1"]],
    expensive:[["2"],[]], skipped:[["6"],["3"]]};
  for (const [name, visible] of Object.entries(expected)) {
    ctx.get("creator-filter-"+name).listeners.click();
    assert.deepEqual(ids(), visible);
    for (const key of Object.keys(expected)) assert.equal(ctx.get("creator-filter-"+key).attributes["aria-pressed"], String(key === name));
    assert.equal(ctx.get("creators-filter-help").hidden, name !== "skipped");
    assert.deepEqual(summary(), statistics);
    assert.equal(ctx.calls.length, count);
    const saved = JSON.parse(ctx.storage.get(`polisher-${kind}-job`));
    assert.deepEqual(saved.catalogs.map(group => group.products.map(item => item.app_id)), expected.all);
    assert.equal(saved.catalogFilter, name);
    assert.equal(ctx.group().children[1].children[1].children[0].textContent,
      name === "all" ? "4 products shown · 25 in Steam catalog" : `${visible[0].length} of 4 products shown · 25 in Steam catalog`);
  }
  ctx.run('downloadCsv = contents => {window.filteredCatalogCsv = contents;}'); ctx.get("creators-export").listeners.click();
  const exported = parseCsv(ctx.run("window.filteredCatalogCsv")).rows;
  assert.deepEqual([...new Set(exported.map(row => row.game_id))].sort(), ["1","2","3","4","6"]);
  assert.equal(exported.filter(row => row.game_id === "1").length, 4);
});

for (const kind of ["developer", "publisher"]) test(`${kind} filtering persists with sorting, independent tabs, empty groups and title Undo`, async () => {
  const ctx = creatorSetup({[`polisher-${kind}-job`]:JSON.stringify(filteredCatalogFixture(kind))}, kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("creator-filter-fair").listeners.click();
  catalogSortButtons(ctx).find(button => button.dataset.sort === "name").listeners.click();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["4","1"]);
  findRemovalButton(ctx.body().children[0]).listeners.click({detail:1});
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1"]);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["4","1"]);
  ctx.get("creator-filter-expensive").listeners.click();
  const second = ctx.get("creator-groups").children[1];
  assert.equal(second.children[1].children[2].hidden, false);
  assert.match(second.children[1].children[2].textContent, /No loaded products match/);
  const restored = creatorSetup({[`polisher-${kind}-job`]:ctx.storage.get(`polisher-${kind}-job`)},kind);
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-filter-expensive").attributes["aria-pressed"], "true");
  assert.deepEqual(restored.body().children.map(row => row.dataset.appId), ["2"]);
  const other = kind === "developer" ? "publisher" : "developer";
  restored.get(other+"s-tab").listeners.click(); await settle();
  assert.equal(restored.get(other+"-filter-all").attributes["aria-pressed"], "true");
  restored.get(kind+"s-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-filter-expensive").attributes["aria-pressed"], "true");
  restored.get("creator-filter-all").listeners.click();
  assert.equal(restored.get("creator-groups").children[1].children[1].children[2].hidden, true);
});

test("catalog filtering follows new default-price results through expansion and currency updates, independently of best offers", async () => {
  const saved = filteredCatalogFixture("developer");
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("creator-filter-expensive").listeners.click();
  // The game is pricier in Poland (79.99 vs 60 PLN), the bundle is cheaper (19.99 vs 20 PLN).
  const added = offerFixture();
  added.app_id = "7";
  Object.assign(added.comparison.alternatives[0], {original_amount:15, amount_in_home:60});
  added.comparison.is_fair = false;
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{studio:{products:[{app_id:"7",name:added.name}],next_start:50,has_more:false,total:25}},items:[added],rates:[],warnings:[]});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["2","7"]);
  ctx.get("developers-show-best-offers").checked = true; ctx.get("developers-show-best-offers").listeners.change();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["2","7"]);
  const paired = contentText(ctx.body().children[1]);
  assert.match(paired, /Primary · game/);
  assert.match(paired, /Steam best offer/);
  assert.match(paired, /19\.99/);
  const best = ctx.get("developers-show-best-offers-best");
  best.checked = true; best.listeners.change();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["2"]);
  const primaryGame = ctx.get("developers-show-best-offers-game");
  primaryGame.checked = true; primaryGame.listeners.change();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["2","7"]);
  const gbPrices = {"1":5, "2":3, "4":4, "7":15};
  const repriced = [...saved.results, added].map(({app_id, name, comparison, skipped}) => {
    if (!comparison) return {app_id, name, skipped};
    const home_price = {region:"gb", currency:"GBP", amount:gbPrices[app_id]};
    const {original_amount} = comparison.alternatives[0];
    const us = {region:"us", currency:"USD", original_amount, rate_to_home:0.8, amount_in_home:original_amount * 0.8};
    return {app_id, name, comparison:{home_price, alternatives:[us], is_fair:home_price.amount <= us.amount_in_home}};
  });
  chooseCurrencies(ctx, "gb", ["us"]);
  ctx.snapshots.push({state:"complete",message:"Updated",catalogs:{},items:repriced,rates:[],warnings:[]});
  ctx.get("creators-refresh").listeners.click(); await settle();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","7"]);
  const updated = JSON.parse(ctx.storage.get("polisher-developer-job"));
  assert.equal(updated.home, "gb");
  assert.equal(updated.catalogFilter, "expensive");
});

test("invalid saved catalog filters fall back to All games", async () => {
  const saved = {...filteredCatalogFixture("developer"),catalogFilter:"unexpected"};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creator-filter-all").attributes["aria-pressed"], "true");
  assert.equal(ctx.body().children.length, 4);
});

test("both catalog workflows show discovery ahead of shared currencies and retain independent queries", async () => {
  const currencies = pageHtml.indexOf('id="currency-selection-summary"');
  for (const kind of ["developer", "publisher"]) {
    const discovery = pageHtml.indexOf(`id="${kind}-discovery"`);
    assert.ok(discovery >= 0 && discovery < currencies, `${kind} discovery precedes currency selection`);
  }
  const ctx = creatorSetup();
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("creator-query").value = "Developer query";
  assert.equal(ctx.get("developer-discovery").hidden, false);
  assert.equal(ctx.get("publisher-discovery").hidden, true);
  ctx.get("publishers-tab").listeners.click(); await settle();
  assert.equal(ctx.get("developer-discovery").hidden, true);
  assert.equal(ctx.get("publisher-discovery").hidden, false);
  ctx.get("publisher-query").value = "Publisher query";
  ctx.get("wishlist-tab").listeners.click();
  assert.equal(ctx.get("publisher-discovery").hidden, true);
  ctx.get("developers-tab").listeners.click();
  assert.equal(ctx.get("creator-query").value, "Developer query");
  ctx.get("publishers-tab").listeners.click();
  assert.equal(ctx.get("publisher-query").value, "Publisher query");
});

test("saved dynamic creators cannot inject links and preserve exact-name selectors", async () => {
  const good = {id:"developer-"+"a".repeat(24),name:"A & B",homepage:"javascript:alert(1)",icon:"https://evil.test",selector:{kind:"developer",name:"A & B"}};
  const saved = {home:"pl",regions:["us"],request:{mode:"featured"},creators:[good,
    {id:"evil",name:"Bad",selector:{kind:"homepage",clan_id:"1/../secret"}}],catalogs:[],results:[]};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creator-groups").children.length,2);
  const identity = ctx.get("creator-groups").children[1].children[0].children[0];
  assert.equal(identity.children[0].children[0].children[0].src,"/steam-logo.svg");
  assert.equal(identity.children[1].children[0].href,"https://store.steampowered.com/search/?developer=A%20%26%20B");
});

test("an empty added catalog preserves the exchange rates for existing comparisons", async () => {
  const saved = {home:"pl",regions:["us"],request:{mode:"featured"},
    rates:[{currency:"USD",rate_to_pln:4,cache_status:"cache"}],catalogs:[],results:[]};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.snapshots.push({state:"complete",message:"No products",catalogs:{studio:{products:[],next_start:12,has_more:false,total:0}},items:[],rates:[],warnings:[]});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  assert.equal(JSON.parse(ctx.storage.get("polisher-developer-job")).rates[0].rate_to_pln,4);
});

test("creator tab automatically compares examples and preserves wishlist results and baseline", async () => {
  const ctx = creatorSetup();
  ctx.run(`items = ${JSON.stringify([game("99","My wishlist")])}; resultHome = "gb";`);
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("wishlist-panel").hidden, true);
  assert.equal(ctx.get("compare-form").hidden, true);
  assert.equal(ctx.body().children.length, 3);
  assert.equal(ctx.body().children[0].children[1].textContent, "10.00 zł");
  assert.equal(ctx.calls.find(call => call.path === "/api/creator-jobs").body.mode, "products");
  assert.equal(ctx.run("items[0].app_id"), "99");
  assert.equal(ctx.run("resultHome"), "gb");
  ctx.get("wishlist-tab").listeners.click();
  assert.equal(ctx.get("compare-form").hidden, false);
  assert.equal(ctx.get("creators-panel").hidden, true);
  assert.ok(ctx.storage.has("polisher-developer-job"));
});

test("expanded catalogs retain soundtracks, avoid duplicate examples, and refresh displayed IDs", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  const count = () => ctx.group().children[1].children[1].children[0].textContent;
  assert.match(count(), /featured games/);
  const retainedRow = ctx.body().children[0];
  ctx.snapshots.push({state:"complete",message:"Checked catalog.",catalogs:{studio:{products:[{app_id:"1",name:"First"},{app_id:"4",name:"Original Soundtrack"}],next_start:12,has_more:true,total:30}},items:[game("4","Original Soundtrack")],rates:[],warnings:[]});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","2","3","4"]);
  assert.equal(ctx.body().children[0], retainedRow);
  const expanded = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.equal(expanded.mode, "catalog"); assert.equal(expanded.start, 0);
  assert.doesNotMatch(count(), /featured games/);
  ctx.radios.forEach(el => el.checked = el.value === "gb");
  ctx.get("creators-refresh").listeners.click(); await settle();
  const refreshed = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.equal(refreshed.mode, "products"); assert.deepEqual(refreshed.app_ids, ["1","2","3","4"]);
  assert.equal(refreshed.home, "gb");
  assert.equal(JSON.parse(ctx.storage.get("polisher-developer-job")).catalogs[0].nextStart, 12);
  assert.equal(JSON.parse(ctx.storage.get("polisher-developer-job")).catalogs[0].discoveryHome, "pl");
  assert.equal(ctx.body().children.length, 4);
  assert.equal(count(), "4 products shown");
  const saved = JSON.parse(ctx.storage.get("polisher-developer-job"));
  delete saved.catalogs[0].expanded; // Older saved sessions have no explicit expansion flag.
  const restored = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.group().children[1].children[1].children[0].textContent, "4 products shown");
});

test("restored legacy free flag cannot hide a recorded paid storefront", async () => {
  const saved = savedCatalogPair("developer");
  saved.availability = "hide";
  saved.results[0] = {...skipped("1", "no_regional_price"), is_free:true,
    storefront_evidence:{pl:{listing:{value:{is_free:true}}},us:{quote:{value:{final:500}}}},
    default_prices:{us:{amount:5,currency:"USD",amount_in_home:20}}};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.match(contentText(ctx.body()), /20\.00/);
  ctx.run('downloadCsv = contents => {window.exportContents = contents;}');
  ctx.get("creators-export").listeners.click();
  const {rows} = parseCsv(ctx.run("window.exportContents"));
  assert.equal(rows.find(row => row.game_id === "1" && row.storefront === "us").final_price, "5");
});

for (const kind of ["developer", "publisher"]) test(kind + " keeps mixed storefronts and zero quotes in saved results and CSV", async () => {
  const saved = savedCatalogPair(kind);
  saved.availability = "hide";
  const free = {game:{availability:"available", pricing:"free_listing"}};
  const priced = {game:{availability:"available", pricing:"priced"}};
  const restricted = {game:{availability:"restricted", pricing:"missing"}};
  const unknown = {game:{availability:"unknown", pricing:"missing"}};
  const extra = {status:"available", kind:"package", name:"Paid extra", id:8,
    price:{amount:4, currency:"PLN"}, amount_in_home:4};
  const zero = game("3", "Numeric zero");
  zero.comparison.home_price.amount = 0;
  saved.results = [
    {...skipped("1", "no_regional_price"), storefront_status:{pl:free,us:priced},
      default_prices:{us:{amount:5,currency:"USD",amount_in_home:20}},
      best_offers:{pl:extra,us:{status:"unavailable",rate_to_home:4}}},
    {...skipped("2", "app_unavailable"), storefront_status:{pl:restricted,us:free},
      default_prices:{},best_offers:{pl:{status:"unavailable"},us:{status:"unavailable"}}},
    zero
  ];
  saved.catalogs[0].products.push({app_id:"4", name:"Unknown"});
  saved.results.push({...skipped("4","no_regional_price"),storefront_status:{pl:free,us:unknown},
    default_prices:{},best_offers:{pl:{status:"unavailable"},us:{status:"unavailable"}}});
  const ctx = creatorSetup({["polisher-" + kind + "-job"]:JSON.stringify(saved)},kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  const body = () => contentText(ctx.body());
  assert.match(body(), /Free listing/);
  assert.match(body(), /Region restricted/);
  assert.match(body(), /Price unavailable/);
  assert.match(body(), /20\.00/);
  assert.doesNotMatch(body(), /Paid extra/);
  ctx.run('downloadCsv = contents => {window.exportContents = contents;}');
  ctx.get("creators-export").listeners.click();
  const {rows} = parseCsv(ctx.run("window.exportContents"));
  assert.deepEqual([...new Set(rows.map(row => row.game_id))].sort(), ["1","2","3","4"]);
  assert.equal(rows.find(row => row.game_id === "1" && row.storefront === "us").final_price, "5");
  assert.equal(rows.find(row => row.game_id === "1" && row.storefront === "pl").primary_final_price, "");
  assert.equal(rows.find(row => row.game_id === "3" && row.storefront === "pl").final_price, "0");
  assert.ok(ctx.calls.every(call => !call.path.includes("jobs")));
});

for (const kind of ["developer", "publisher"]) test(`${kind} shows free products on demand without changing catalog statistics`, async () => {
  const ctx = creatorSetup({}, kind); ctx.get("creators-tab").listeners.click(); await settle();
  const free = {...skipped("5", "no_regional_price"), is_free:true};
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{studio:{products:[
    {app_id:"4",name:"Demo"},{app_id:"5",name:"Free game"},{app_id:"6",name:"Paid soundtrack"},{app_id:"7",name:"Coming soon"}
  ],next_start:12,has_more:true,total:30}},items:[
    {...skipped("4","no_regional_price"),is_free:true},free,game("6","Paid soundtrack"),skipped("7","no_regional_price")
  ],rates:[],warnings:[]});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","2","3","6"]);
  ctx.get("creator-availability-all").listeners.click();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","2","3","6","7"]);
  const toggle = ctx.get("creator-show-free");
  const statistics = () => contentText(ctx.group().children[0].children[1]);
  const before = statistics(), calls = ctx.calls.length;
  toggle.checked = true; toggle.listeners.change();
  assert.equal(ctx.body().children.length, 7);
  assert.equal(ctx.get("creator-count-skipped").textContent, 3);
  assert.equal(statistics(), before);
  ctx.get("creator-availability-hide").listeners.click();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","2","3","4","5","6"]);
  assert.match(contentText(ctx.body().children[3]), /Free product/);
  toggle.checked = false; toggle.listeners.change();
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId), ["1","2","3","6"]);
  assert.equal(ctx.calls.length, calls);
  toggle.checked = true; toggle.listeners.change();
  const restored = creatorSetup(Object.fromEntries(ctx.storage),kind);
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-show-free").checked, true);
  assert.equal(restored.body().children.length, 6);
  assert.equal(restored.get((kind === "developer" ? "publisher" : "developer")+"-show-free").checked, false);
  ctx.get("creators-refresh").listeners.click(); await settle();
  assert.deepEqual(ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body.app_ids,["1","2","3","4","5","6","7"]);
});

test("free-only catalog pages still advance to later paid products", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{studio:{products:[{app_id:"4",name:"Demo"}],next_start:12,has_more:true,total:24}},items:[{...skipped("4","no_regional_price"),is_free:true}],rates:[],warnings:[]});
  const more = ctx.group().children[1].children[1].children[1];
  more.listeners.click(); await settle();
  assert.equal(ctx.body().children.length,3);
  assert.equal(more.hidden,false);
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{studio:{products:[{app_id:"5",name:"Paid game"}],next_start:24,has_more:false,total:24}},items:[game("5","Paid game")],rates:[],warnings:[]});
  more.listeners.click(); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body.start,12);
  assert.equal(ctx.body().children.length,4);
  assert.equal(more.hidden,true);
});

test("creator icons fall back to Steam and terminal catalogs hide Load more", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  const img = ctx.group().children[0].children[0].children[0].children[0].children[0]; img.listeners.error();
  assert.equal(img.src, "/steam-logo.svg");
  assert.equal(img.referrerPolicy, "no-referrer");
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{studio:{products:[],next_start:12,has_more:false,total:3}},items:[],rates:[],warnings:[]});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  assert.equal(ctx.group().children[1].children[1].children[1].hidden, true);
});

test("creator averages weight products equally and update after loading more", async () => {
  const comparison = (id, home, usd, eur, fair = false) => ({app_id:id,name:id,developers:[],publishers:[],comparison:{
    home_price:{amount:home},alternatives:[{region:"us",currency:"USD",original_amount:usd,rate_to_home:1,amount_in_home:usd},
      {region:"de",currency:"EUR",original_amount:eur,rate_to_home:1,amount_in_home:eur}],is_fair:fair}});
  const saved = {home:"pl",regions:["us","de"],request:{mode:"featured"},rates:[],
    catalogs:[{id:"studio",products:[{app_id:"1",name:"First"},{app_id:"2",name:"Second"},{app_id:"3",name:"Unavailable"}],nextStart:0,hasMore:true,total:null}],
    results:[comparison("1",120,100,150),comparison("2",20,10,0),skipped("3","no_regional_price")]};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  const statistics = () => ctx.group().children[0].children[1];
  assert.equal(statistics().children[0].children[0].textContent,"Average PLN vs USD");
  assert.equal(statistics().children[0].children[1].textContent,"+60.0%");
  assert.equal(statistics().children[0].children[3].children[1].textContent,"+60.0%");
  assert.equal(statistics().children[0].children[2].textContent,"2 products compared");
  assert.equal(statistics().children[1].children[1].textContent,"−20.0%");
  assert.equal(statistics().children[1].children[3].children[1].textContent,"−20.0%");
  assert.equal(statistics().children[1].children[2].textContent,"1 product compared");
  assert.match(statistics().children[2].textContent,/2 of 3 compared · 0 cheaper\/equal · 2 pricier · 1 uncompared/);
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{studio:{products:[{app_id:"1",name:"First"},{app_id:"4",name:"Soundtrack"},{app_id:"5",name:"Demo"}],next_start:12,has_more:false,total:5}},
    items:[comparison("4",30,60,40,true),{...skipped("5","no_regional_price"),is_free:true}],rates:[],warnings:[]});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  assert.equal(statistics().children[0].children[1].textContent,"+23.3%");
  assert.equal(statistics().children[0].children[3].children[1].textContent,"+20.0%");
  assert.equal(statistics().children[1].children[1].textContent,"−22.5%");
  assert.equal(statistics().children[1].children[3].children[1].textContent,"−22.5%");
  assert.match(statistics().children[2].textContent,/3 of 4 compared · 1 cheaper\/equal · 2 pricier · 1 uncompared/);
  ctx.radios.forEach(el => el.checked = el.value === "gb");
  assert.equal(statistics().children[0].children[0].textContent,"Average PLN vs USD");
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{},items:[comparison("1",40,100,50,true),{...skipped("5","no_regional_price"),is_free:true}],rates:[],warnings:[]});
  ctx.get("creators-refresh").listeners.click(); await settle();
  assert.equal(statistics().children[0].children[0].textContent,"Average GBP vs USD");
  assert.equal(statistics().children[0].children[1].textContent,"−60.0%");
  assert.equal(statistics().children[0].children[3].children[1].textContent,"−60.0%");
  assert.match(statistics().children[2].textContent,/1 of 4 compared.*3 pending/);
});

test("creator statistics show no average while results are pending or reference prices are zero", async () => {
  const ctx = creatorSetup();
  ctx.snapshots.push({state:"running",message:"Checking",catalogs:{},items:[],rates:[],warnings:[]});
  ctx.get("creators-tab").listeners.click(); await settle();
  let stats = ctx.group().children[0].children[1];
  assert.equal(stats.children[0].children[1].textContent,"—");
  assert.equal(stats.children[0].children[3].children[1].textContent,"—");
  assert.match(stats.children[2].textContent,/0 of 3 compared.*3 pending/);
  const zero = game("1","First"); zero.comparison.alternatives[0].amount_in_home = 0;
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{},items:[zero,skipped("2","app_unavailable")],rates:[],warnings:[]});
  [...ctx.timers.values()][0](); await settle();
  stats = ctx.group().children[0].children[1];
  assert.equal(stats.children[0].children[1].textContent,"—");
  assert.equal(stats.children[0].children[2].textContent,"0 products compared");
  assert.equal(stats.children[0].children[3].children[1].textContent,"—");
  assert.match(stats.children[2].textContent,/1 of 3 compared.*1 uncompared · 1 pending/);
});

test("restored creator results keep expanded products and running jobs reconnect", async () => {
  const saved = {home:"gb",regions:["us"],request:{mode:"catalog"},job:{id:"a".repeat(32),token:"b".repeat(43)},
    catalogs:[{id:"studio",products:[{app_id:"4",name:"Soundtrack"}],nextStart:12,hasMore:true,total:30}],
    results:[game("4","Soundtrack")],rates:[]};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.body().children.length, 1);
  assert.equal(ctx.body().children[0].children[1].textContent, "10.00 GBP");
  assert.ok(ctx.radios.find(el => el.value === "gb").checked);
  assert.ok(ctx.calls.some(call => call.path.startsWith("/api/jobs/")));
  assert.ok(!ctx.calls.some(call => call.path === "/api/creator-jobs"));
});

test("creator comparisons wait behind a wishlist and lock shared controls while running", async () => {
  const ctx = creatorSetup(); ctx.run("setBusy(true);");
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.ok(!ctx.calls.some(call => call.path === "/api/creator-jobs"));
  assert.match(ctx.get("creators-progress").textContent, /Waiting for the current comparison/);
  ctx.run("setBusy(false);");
  ctx.snapshots.push({state:"running",message:"Checking",catalogs:{},items:[],rates:[],warnings:[]});
  await settle();
  assert.equal(ctx.run("window.creatorPane.busy"), true);
  assert.ok(ctx.radios.every(el => el.disabled));
  assert.equal(ctx.get("analyze").disabled, true);
  assert.equal(ctx.get("retry").disabled, true);
  ctx.run('items = [{app_id:"existing-wishlist"}];');
  await ctx.run('start({identifier:"example",regions:["us"],home:"pl"})');
  assert.equal(ctx.run('items[0].app_id'), "existing-wishlist");
  ctx.get("creators-cancel").listeners.click(); await settle();
  assert.ok(ctx.calls.some(call => call.path.endsWith("/cancel")));
});

test("developer and publisher tabs retain independent searches, groups, prices, and saved cursors", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  const retained = ctx.body().children[0];
  const developer = {id:"developer-"+"d".repeat(24),name:"Valve",selector:{kind:"developer",name:"Valve"}};
  ctx.searches.push({creators:[],exact_matches:[developer]});
  ctx.get("creator-query").value = "Valve";
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.equal(ctx.calls.filter(call => call.path === "/api/creators/search").at(-1).body.role,"developer");
  ctx.get("creator-search-results").children[0].children[0].children[0].listeners.click(); await settle();
  const developerState = ctx.storage.get("polisher-developer-job");
  ctx.get("publishers-tab").listeners.click(); await settle();
  assert.equal(ctx.get("developers-panel").hidden,true);
  assert.equal(ctx.get("publishers-panel").hidden,false);
  assert.equal(ctx.get("publisher-groups").children.length,1);
  assert.equal(ctx.get("publisher-search-results").children.length,0);
  const publisher = {id:"publisher-"+"e".repeat(24),name:"Valve",selector:{kind:"publisher",name:"Valve"}};
  ctx.searches.push({creators:[],exact_matches:[publisher,developer]});
  ctx.get("publisher-query").value = "Valve";
  await ctx.get("publisher-search-form").listeners.submit({preventDefault(){}});
  assert.equal(ctx.calls.filter(call => call.path === "/api/creators/search").at(-1).body.role,"publisher");
  assert.equal(ctx.get("publisher-search-results").children.length,1);
  ctx.get("publisher-search-results").children[0].children[0].children[0].listeners.click(); await settle();
  assert.deepEqual(ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body.selector,publisher.selector);
  assert.equal(ctx.storage.get("polisher-developer-job"),developerState);
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.body().children[0],retained);
  assert.equal(ctx.get("creator-groups").children.length,2);
  assert.equal(ctx.get("creator-query").value,"Valve");
  assert.equal(ctx.get("creator-search-results").children[0].children[0].children[0].textContent,"✓ Added");
  const restored = creatorSetup(Object.fromEntries(ctx.storage));
  restored.get("creators-tab").listeners.click(); await settle();
  restored.get("publishers-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-groups").children.length,2);
  assert.equal(restored.get("publisher-groups").children.length,2);
  assert.equal(restored.calls.filter(call => call.path === "/api/creator-jobs").length,0);
});

test("a running developer job blocks publisher additions and can be cancelled after switching back", async () => {
  const ctx = creatorSetup();
  ctx.snapshots.push({state:"running",message:"Checking",catalogs:{},items:[],rates:[],warnings:[]});
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("publishers-tab").listeners.click(); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length,1);
  assert.equal(ctx.get("publishers-refresh").disabled,true);
  assert.equal(ctx.get("analyze").disabled,true);
  assert.equal(ctx.run("window.creatorPane.busy"),true);
  ctx.get("creators-tab").listeners.click(); await settle();
  await ctx.get("creators-cancel").listeners.click();
  assert.ok(ctx.calls.some(call => call.path.endsWith("/cancel")));
});

test("legacy selections migrate by credit role and homepage catalogs are discarded", async () => {
  const developer = {id:"developer-"+"a".repeat(24),name:"Dev",selector:{kind:"developer",name:"Dev"}};
  const publisher = {id:"publisher-"+"b".repeat(24),name:"Pub",selector:{kind:"publisher",name:"Pub"}};
  const homepage = {id:"steam-123",name:"Home",selector:{kind:"homepage",clan_id:"123"}};
  const saved = {home:"pl",regions:["us"],request:{mode:"catalog"},creators:[developer,publisher,homepage],
    catalogs:[{id:developer.id,products:[{app_id:"4",name:"Dev game"}],nextStart:25,total:40,hasMore:true},
      {id:publisher.id,products:[{app_id:"5",name:"Pub game"}],nextStart:25,total:40,hasMore:true},
      {id:homepage.id,products:[{app_id:"6",name:"Homepage game"}],nextStart:12,total:20,hasMore:true}],results:[]};
  const ctx = creatorSetup({"polisher-creator-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("publishers-tab").listeners.click(); await settle();
  const dev = JSON.parse(ctx.storage.get("polisher-developer-job"));
  const pub = JSON.parse(ctx.storage.get("polisher-publisher-job"));
  assert.equal(dev.creators.some(c => c.id === developer.id),true);
  assert.equal(pub.creators.some(c => c.id === publisher.id),true);
  assert.equal(dev.creators.some(c => c.selector.kind !== "developer"),false);
  assert.equal(pub.creators.some(c => c.selector.kind !== "publisher"),false);
  assert.equal(dev.catalogs.find(c => c.id === developer.id).nextStart,25);
  assert.equal(pub.catalogs.find(c => c.id === publisher.id).nextStart,25);
  assert.equal(dev.catalogs.some(c => c.id === homepage.id),false);
});

test("changed publisher defaults replace retired examples while preserving user catalogs", async () => {
  const retired = {id:"publisher-"+"a".repeat(24),name:"Self publisher",selector:{kind:"publisher",name:"Self publisher"},examples:[{app_id:"9",name:"Old game"}]};
  const selected = {id:"publisher-"+"b".repeat(24),name:"Selected publisher",selector:{kind:"publisher",name:"Selected publisher"},examples:[]};
  const saved = {home:"pl",regions:["us"],request:{mode:"products"},creators:[retired,selected],
    catalogs:[{id:selected.id,products:[{app_id:"4",name:"Selected game"}],nextStart:25,total:40,hasMore:true}],results:[]};
  const ctx = creatorSetup({"polisher-publisher-job":JSON.stringify(saved)},"publisher");
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creator-groups").children.length,2);
  const updated = JSON.parse(ctx.storage.get("polisher-publisher-job"));
  assert.equal(updated.creators.some(c => c.id === retired.id),false);
  assert.equal(updated.creators.some(c => c.id === selected.id),true);
  assert.equal(updated.catalogs.find(c => c.id === selected.id).nextStart,25);
  assert.deepEqual(updated.featuredIds,["studio"]);
  assert.deepEqual(ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body.app_ids,["1","2","3","4"]);
  const restored = creatorSetup({"polisher-publisher-job":JSON.stringify(updated)},"publisher");
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.calls.filter(call => call.path === "/api/creator-jobs").length,0);
});

test("all twenty catalog selections survive restoration", async () => {
  const catalogs = Array.from({length:19}, (_,i) => ({id:"developer-"+(i+1).toString(16).padStart(24,"0"),
    name:"Developer "+i,selector:{kind:"developer",name:"Developer "+i}}));
  const saved = {home:"pl",regions:["us"],request:{mode:"products"},
    creators:[{id:"studio",name:"Studio",selector:{kind:"developer",name:"Studio"}},...catalogs],catalogs:[],results:[]};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creator-groups").children.length,20);
  assert.equal(JSON.parse(ctx.storage.get("polisher-developer-job")).creators.at(-1).id,catalogs.at(-1).id);
});

for (const kind of ["developer", "publisher"]) test(`${kind} credits switch between compact text and an aligned column without requests`, async () => {
  const ctx = creatorSetup(); ctx.get(kind + "s-tab").listeners.click(); await settle();
  const get = id => ctx.get(id.replace(/^creators-/, kind + "s-").replace(/^creator-/, kind + "-"));
  const group = () => get("creator-groups").children[0];
  const table = () => group().children[1].children[0].children[0];
  const row = () => table().children[2].children[0];
  const credit = kind === "developer" ? "Test publisher, Co-publisher" : "Test developer";
  const label = kind === "developer" ? "Publisher" : "Developer";
  assert.equal(row().children[0].children.at(-1).textContent, `${label}: ${credit}`);
  assert.equal(row().children.length,4);
  const calls = ctx.calls.length;
  get("creator-show-credits").checked = true; get("creator-show-credits").listeners.change();
  assert.equal(row().children.length,5); assert.equal(row().children[1].textContent,credit);
  assert.equal(row().children[0].querySelector(".catalog-credit"), null);
  assert.equal(table().children[0].children.length,5);
  assert.equal(table().children[1].children[0].children[1].children[0].children[0].textContent,label.toUpperCase());
  assert.equal(get("creator-columns-colgroup").children.length,5);
  assert.equal(get("creator-columns-head").children[0].children.length,5);
  assert.match(row().children[3].className,/catalog-foreign-price/);
  assert.equal(ctx.calls.length,calls);
  const restored = creatorSetup(Object.fromEntries(ctx.storage),kind);
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-show-credits").checked,true);
  assert.equal(restored.body().children[0].children[1].textContent,credit);
  get("creator-show-credits").checked = false; get("creator-show-credits").listeners.change();
  assert.equal(row().children.length,4);
  assert.equal(row().children[0].children.at(-1).textContent,`${label}: ${credit}`);
  assert.equal(table().children[0].children.length,4);
  assert.equal(get("creator-columns-head").children[0].children.length,4);
});

test("credit columns retain separate pinned cells for pending and uncompared prices", async () => {
  const ctx = creatorSetup();
  ctx.snapshots.push({state:"running",message:"Checking…",catalogs:{},items:[skipped("1","app_unavailable")],rates:[],warnings:[]});
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("creator-availability-all").listeners.click();
  ctx.get("creator-show-credits").checked = true; ctx.get("creator-show-credits").listeners.change();
  const rows = ctx.body().children;
  assert.equal(rows[0].children[1].textContent,"Unavailable");
  assert.equal(rows[1].children[1].textContent,"Loading…");
  assert.equal(rows[0].children.length,5);
  assert.equal(rows[1].children.length,5);
  assert.match(rows[0].children[2].className,/pinned-home/);
  assert.match(rows[1].children[4].className,/pinned-difference/);
  assert.equal(ctx.get("creator-columns-head").children[0].children.length,5);
});

test("saved catalog prices without credits refresh once and retain loaded products", async () => {
  const old = {home:"pl",regions:["us","de"],request:{mode:"featured"},rates:[],
    catalogs:[{id:"studio",products:[{app_id:"1",name:"First"}],nextStart:25,hasMore:true,total:40}],
    results:[game("1","First")]};
  delete old.results[0].developers; delete old.results[0].publishers;
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify(old)});
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.deepEqual(ctx.calls.find(c => c.path === "/api/creator-jobs").body.app_ids,["1"]);
  const saved = JSON.parse(ctx.storage.get("polisher-developer-job"));
  assert.equal(saved.catalogs[0].nextStart,25);
  const restored = creatorSetup({"polisher-developer-job":JSON.stringify(saved)});
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.calls.filter(c => c.path === "/api/creator-jobs").length,0);
});

for (const kind of ["developer","publisher"]) test(`${kind} switch preserves groups, CSV, credit mode and cursor context`, async () => {
  const ctx = creatorSetup({},kind); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.snapshots.push({state:"complete",message:"Expanded",items:[game("4","Soundtrack")],rates:[],warnings:[],catalogs:{studio:{products:[{app_id:"1",name:"First"},{app_id:"4",name:"Soundtrack"}],next_start:25,has_more:false,total:25}}});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  ctx.get("creator-show-credits").checked = true; ctx.get("creator-show-credits").listeners.change();
  ctx.run('downloadCsv = value => {window.csv = value;}'); ctx.get("creators-export").listeners.click();
  const csv = ctx.run("window.csv"), row = ctx.body().children[0];
  chooseCurrencies(ctx,"gb",["us"]);
  ctx.snapshots.push({state:"running",message:"Checking",items:[],rates:[],warnings:[],catalogs:{}});
  ctx.get("update-currencies").listeners.click(); await settle();
  const submitted = ctx.calls.filter(c => c.path === "/api/creator-jobs").at(-1).body;
  assert.deepEqual(submitted,{home:"gb",regions:["us"],mode:"products",app_ids:["1","2","3","4"],catalog_memberships:{studio:["1","2","3","4"]}});
  assert.equal(ctx.body().children[0],row);
  ctx.get("creators-export").listeners.click();
  const withoutTime = value => parseCsv(value).rows.map(({exported_at_utc, ...row}) => row);
  assert.deepEqual(withoutTime(ctx.run("window.csv")),withoutTime(csv));
  assert.equal(ctx.radios.every(el => el.disabled),true);
  const pending = JSON.parse(ctx.storage.get(`polisher-${kind}-job`));
  assert.equal(pending.home,"pl"); assert.equal(pending.currencyUpdating,true);
  ctx.snapshots.push({state:"complete",message:"Done",items:[1,2,3,4].map(id => game(String(id),"Updated")),rates:[],warnings:[],catalogs:{}});
  await [...ctx.timers.values()].at(-1)(); await settle();
  const saved = JSON.parse(ctx.storage.get(`polisher-${kind}-job`));
  assert.equal(saved.home,"gb"); assert.equal(saved.catalogs[0].nextStart,25);
  assert.equal(saved.catalogs[0].discoveryHome,"pl");
  assert.equal(ctx.get("creator-show-credits").checked,true);
  assert.equal(ctx.get("creator-columns-head").children[0].children.length,5);
  assert.equal(ctx.group().children[1].children[1].children[1].hidden,false);
  ctx.get("creators-export").listeners.click(); assert.equal(parseCsv(ctx.run("window.csv")).rows[0].baseline_currency,"GBP");
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  assert.equal(ctx.calls.filter(c => c.path === "/api/creator-jobs").at(-1).body.start,0);
  assert.equal(ctx.body().children.length,4);
});

for (const kind of ["developer", "publisher"]) for (const outcome of ["failed", "cancelled", "partial", 429, 404]) {
  test(`${kind} catalog ${outcome} recovery repeats the original catalog and page while retaining other results`, async () => {
    const ctx = creatorSetup({}, kind); ctx.get("creators-tab").listeners.click(); await settle();
    const retained = ctx.body().children[0], id = kind+"-"+"d".repeat(24), name = "New studio";
    ctx.searches.push({exact_matches:[{id,name,selector:{kind,name}}]}); ctx.get("creator-query").value = name;
    await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
    if (outcome === 429) ctx.submissions.push({httpStatus:429,error:"Busy"});
    else ctx.snapshots.push(outcome === 404 ? {httpStatus:404,error:"Expired"} : {
      state:outcome, message:"Stopped",error:outcome === "failed" ? "Discovery failed" : null,
      catalogs:outcome === "partial" ? {[id]:{products:[{app_id:"4",name:"New game"}],next_start:25,has_more:true,total:50}} : {},
      items:outcome === "partial" ? [skipped("4","request_failure")] : [],rates:[],warnings:[]});
    const button = ctx.get("creator-search-results").children[0].children[0].children[0];
    button.listeners.click();
    assert.equal(button.dataset.state, "adding");
    await settle();
    assert.equal(button.dataset.state, "retry");
    assert.equal(button.disabled, false);
    const original = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
    assert.equal(ctx.get("creators-refresh").textContent,"Retry loading New studio ↻");
    assert.equal(ctx.get("creators-refresh").disabled,false);
    assert.equal(ctx.body().children[0], retained);
    ctx.radios.forEach(radio => radio.checked = radio.value === "gb");
    ctx.snapshots.push({state:"complete",message:"Done",catalogs:{[id]:{products:[{app_id:"4",name:"New game"}],next_start:25,has_more:true,total:50}},
      items:[game("4","New game")],rates:[],warnings:[]});
    if (outcome === "failed") button.listeners.click();
    else ctx.get("creators-refresh").listeners.click();
    await settle();
    assert.equal(button.dataset.state, "added");
    assert.deepEqual(ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body, original);
    const saved = JSON.parse(ctx.storage.get(`polisher-${kind}-job`));
    assert.deepEqual(saved.catalogs.find(group => group.id === id).products.map(item => item.app_id),["4"]);
    assert.equal(saved.comparisonRetry,null);
    assert.equal(ctx.get("creators-refresh").textContent,"Recheck prices ↻");
    assert.equal(ctx.get("creators-refresh-info").hidden,false);
    assert.equal(ctx.body().children[0],retained);
  });
}

for (const kind of ["developer", "publisher"]) for (const state of ["failed", "cancelled", "partial"]) {
  test(`${kind} ${state} initial price retry keeps original currencies through reload and ignores later drafts`, async () => {
    const snapshot = {state,message:"Stopped",error:state === "failed" ? "Upstream failed" : null,
      catalogs:{},items:state === "partial" ? [game("1","First"),skipped("2","request_failure")] : [],rates:[],warnings:[]};
    const ctx = creatorSetup({},kind,false,[snapshot]); ctx.get("creators-tab").listeners.click(); await settle();
    assert.equal(ctx.get("creators-refresh").textContent,"Retry comparison ↻");
    assert.equal(ctx.get("creators-refresh-info").hidden,true);
    const original = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
    const restored = creatorSetup(Object.fromEntries(ctx.storage),kind);
    restored.get("creators-tab").listeners.click(); await settle();
    assert.equal(restored.calls.filter(call => call.path === "/api/creator-jobs").length,0);
    assert.equal(restored.get("creators-refresh").textContent,"Retry comparison ↻");
    restored.radios.forEach(radio => radio.checked = radio.value === "gb");
    restored.get("creator-filter-fair").listeners.click();
    restored.get("creator-show-credits").checked = true; restored.get("creator-show-credits").listeners.change();
    restored.get("creators-refresh").listeners.click(); await settle();
    assert.deepEqual(restored.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body,original);
    const saved = JSON.parse(restored.storage.get(`polisher-${kind}-job`));
    assert.equal(saved.home,"pl"); assert.equal(saved.catalogFilter,"fair"); assert.equal(saved.showCredits,true);
    assert.equal(saved.comparisonRetry,null);
  });
}

for (const kind of ["developer", "publisher"]) test(`${kind} interrupted expansion retries its original page after reload without advancing or duplicating products`, async () => {
  const ctx = creatorSetup({},kind); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.snapshots.push({state:"partial",message:"Incomplete",items:[skipped("4","request_failure")],rates:[],warnings:[],
    catalogs:{studio:{products:[{app_id:"4",name:"Fourth"}],next_start:25,has_more:true,total:100}}});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  const stored = JSON.parse(ctx.storage.get(`polisher-${kind}-job`));
  assert.equal(stored.catalogs[0].nextStart,25);
  assert.equal(stored.comparisonRetry.start,0);
  const restored = creatorSetup(Object.fromEntries(ctx.storage),kind);
  restored.get("creators-tab").listeners.click(); await settle();
  restored.radios.forEach(radio => radio.checked = radio.value === "gb");
  restored.snapshots.push({state:"complete",message:"Done",items:[game("4","Fourth")],rates:[],warnings:[],
    catalogs:{studio:{products:[{app_id:"4",name:"Fourth"}],next_start:25,has_more:true,total:100}}});
  restored.get("creators-refresh").listeners.click(); await settle();
  const replay = restored.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.equal(replay.mode,"catalog"); assert.equal(replay.start,0); assert.equal(replay.home,"pl");
  assert.deepEqual(restored.body().children.map(row => row.dataset.appId),["1","2","3","4"]);
});

test("initial catalog registry failures have an enabled recovery action that respects the shared worker lock", async () => {
  const ctx = creatorSetup();
  ctx.run(`const registryFetch = fetch; window.registryAttempts = 0;
    fetch = async (path, options) => path === '/api/creators' && ++window.registryAttempts <= 2
      ? {ok:false,status:503,json:async()=>({error:'Registry unavailable'})} : registryFetch(path,options);`);
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creators-refresh").textContent,"Retry loading catalogs ↻");
  assert.equal(ctx.get("creators-refresh").disabled,false);
  assert.equal(ctx.get("creator-search-submit").disabled,true);
  ctx.run('setBusy(true)'); ctx.get("creators-refresh").listeners.click(); await settle();
  assert.equal(ctx.run("window.registryAttempts"),1);
  assert.equal(ctx.get("creators-refresh").disabled,true);
  ctx.run('setBusy(false)'); ctx.get("creators-refresh").listeners.click(); await settle();
  assert.equal(ctx.run("window.registryAttempts"),2);
  assert.equal(ctx.get("creators-refresh").textContent,"Retry loading catalogs ↻");
  ctx.get("creators-refresh").listeners.click(); await settle();
  assert.equal(ctx.run("window.registryAttempts"),3);
  assert.equal(ctx.get("creators-refresh").textContent,"Recheck prices ↻");
  assert.equal(ctx.get("creator-search-submit").disabled,false);
  assert.equal(ctx.body().children.length,3);
});

test("retrying a price comparison excludes removed products and retains Undo behavior", async () => {
  const ctx = creatorSetup({},"developer",false,[{state:"partial",message:"Partial",catalogs:{},
    items:[game("1","First"),skipped("2","request_failure"),game("3","Third")],rates:[],warnings:[]}]);
  ctx.get("creators-tab").listeners.click(); await settle();
  findRemovalButton(ctx.body().children[1]).listeners.click({detail:1});
  expireRemoval(ctx,"developer","2"); await settle();
  ctx.snapshots.push({state:"complete",message:"Done",items:[game("1","First"),game("3","Third")],catalogs:{},rates:[],warnings:[]});
  ctx.get("creators-refresh").listeners.click(); await settle();
  const replay = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.deepEqual(replay.app_ids,["1","3"]); assert.deepEqual(replay.excluded_app_ids,["2"]);
  assert.deepEqual(ctx.body().children.map(row => row.dataset.appId),["1","3"]);
});

test("removing a catalog clears its pending retry instead of rediscovering it", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.snapshots.push({state:"failed",message:"Failed",error:"Discovery unavailable",items:[],catalogs:{},rates:[],warnings:[]});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  assert.equal(ctx.get("creators-refresh").textContent,"Retry loading Studio ↻");
  findCatalogRemoveButton(ctx.group()).listeners.click({detail:1});
  assert.equal(JSON.parse(ctx.storage.get("polisher-developer-job")).comparisonRetry,null);
  assert.equal(ctx.get("creators-refresh").textContent,"Recheck prices ↻");
});

test("partial currency updates retain a contextual retry for the displayed selection", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  chooseCurrencies(ctx,"gb",["us"]);
  ctx.snapshots.push({state:"partial",message:"Partial",catalogs:{},items:[skipped("1","request_failure")],rates:[],warnings:[]});
  ctx.get("update-currencies").listeners.click(); await settle();
  assert.equal(ctx.get("creators-refresh").textContent,"Retry currency update ↻");
  chooseCurrencies(ctx,"no",["de"]); ctx.get("creators-refresh").listeners.click(); await settle();
  const replay = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.equal(replay.home,"gb"); assert.deepEqual(replay.regions,["us"]);
});

test("expired restored catalog jobs recover the original request from older saved state", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.snapshots.push({state:"running",message:"Checking",items:[game("4","Fourth")],rates:[],warnings:[],
    catalogs:{studio:{products:[{app_id:"4",name:"Fourth"}],next_start:25,has_more:true,total:50}}});
  ctx.group().children[1].children[1].children[1].listeners.click(); await settle();
  const saved = JSON.parse(ctx.storage.get("polisher-developer-job")); delete saved.comparisonRetry;
  const restored = creatorSetup({"polisher-developer-job":JSON.stringify(saved)},"developer",false,[{httpStatus:404,error:"Expired"}]);
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creators-refresh").textContent,"Retry loading Studio ↻");
  assert.equal(restored.calls.filter(call => call.path === "/api/creator-jobs").length,0);
  restored.get("creators-refresh").listeners.click(); await settle();
  const replay = restored.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.equal(replay.mode,"catalog"); assert.equal(replay.start,0); assert.equal(replay.home,"pl");
});

test("removing all retry products ends recovery without submitting an empty comparison", async () => {
  const ctx = creatorSetup({},"developer",false,[{state:"partial",message:"Partial",items:[skipped("1","request_failure")],catalogs:{},rates:[],warnings:[]}]);
  ctx.get("creators-tab").listeners.click(); await settle();
  const count = ctx.calls.filter(call => call.path === "/api/creator-jobs").length;
  findCatalogRemoveButton(ctx.group()).listeners.click({detail:1}); expireRemoval(ctx,"developer-catalog","studio"); await settle();
  ctx.get("creators-refresh").listeners.click(); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length,count);
  assert.match(ctx.get("creators-notice").textContent,/products.*removed/);
  assert.equal(ctx.get("creators-refresh").textContent,"Recheck prices ↻");
});

test("saved retry payloads validate currencies IDs and page bounds, and reconstruct trusted selectors", async () => {
  const base = savedCatalogPair("developer");
  const good = {mode:"products",home:"pl",regions:["us"],app_ids:["1","2","3"]};
  for (const comparisonRetry of [{...good,home:"invalid"},{...good,app_ids:["../bad"]},
    {...good,app_ids:["1","1"]},{mode:"catalog",home:"pl",regions:["us"],creator_id:"studio",start:100001}]) {
    const ctx = creatorSetup({"polisher-developer-job":JSON.stringify({...base,comparisonRetry})});
    ctx.get("creators-tab").listeners.click(); await settle();
    assert.equal(ctx.get("creators-refresh").textContent,"Recheck prices ↻");
    assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length,0);
  }
  const comparisonRetry = {mode:"catalog",home:"pl",regions:["us"],creator_id:"studio",start:0,
    selector:{kind:"publisher",name:"Untrusted"},url:"https://untrusted.test",token:"not-a-job-token"};
  const ctx = creatorSetup({"polisher-developer-job":JSON.stringify({...base,comparisonRetry})});
  ctx.get("creators-tab").listeners.click(); await settle(); ctx.get("creators-refresh").listeners.click(); await settle();
  const replay = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.deepEqual(replay.selector,{kind:"developer",name:"Studio"});
  assert.equal(replay.url,undefined); assert.equal(replay.token,undefined);
});

test("catalog retry state stays independent between role tabs and name-search failures", async () => {
  const ctx = creatorSetup({},"developer",false,[{state:"failed",message:"Failed",error:"Temporary problem",items:[],catalogs:{},rates:[],warnings:[]}]);
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("publishers-tab").listeners.click(); await settle();
  assert.equal(ctx.get("publishers-refresh").textContent,"Recheck prices ↻");
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creators-refresh").textContent,"Retry comparison ↻");
  ctx.searches.push({error:"Search unavailable"}); ctx.get("creator-query").value = "Valve";
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.equal(ctx.get("creators-refresh").textContent,"Retry comparison ↻");
  assert.equal(ctx.get("creator-search-status").textContent,"Search unavailable");
});

test("an initial failed comparison can explicitly switch currencies instead of repeating its original settings", async () => {
  const ctx = creatorSetup({},"developer",false,[{state:"failed",message:"Failed",error:"Temporary problem",items:[],catalogs:{},rates:[],warnings:[]}]);
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creators-refresh").textContent,"Retry comparison ↻");
  chooseCurrencies(ctx,"gb",["us"]);
  assert.equal(ctx.get("update-currencies").disabled,false);
  ctx.get("update-currencies").listeners.click(); await settle();
  const submitted = ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body;
  assert.equal(submitted.home,"gb"); assert.deepEqual(submitted.app_ids,["1","2","3"]);
  assert.equal(JSON.parse(ctx.storage.get("polisher-developer-job")).comparisonRetry,null);
});

for (const outcome of ["failed","cancelled",429,404,"partial"]) test(`catalog update outcome ${outcome} keeps snapshots and retry coherent`, async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  chooseCurrencies(ctx,"gb",["us"]);
  if (outcome === 429) ctx.submissions.push({httpStatus:429,error:"Slow down"});
  else ctx.snapshots.push(outcome === 404 ? {httpStatus:404,error:"Expired"} : {state:outcome,message:"Done",items:[skipped("1","request_failed")],rates:[],warnings:[],catalogs:{}});
  ctx.get("update-currencies").listeners.click(); await settle();
  const saved = JSON.parse(ctx.storage.get("polisher-developer-job"));
  assert.equal(saved.home,outcome === "partial" ? "gb" : "pl");
  assert.equal(ctx.run("comparisonCoordinator.busy"),false);
  if (outcome !== "partial") {
    assert.equal(saved.results.length,3);
    assert.match(ctx.get("creators-refresh").textContent,/Retry currency/);
    chooseCurrencies(ctx,"no",["de"]);
    ctx.get("creators-refresh").listeners.click(); await settle();
    assert.equal(ctx.calls.filter(c => c.path === "/api/creator-jobs").at(-1).body.home,"gb");
  } else assert.equal(saved.results[0].skipped.category,"request_failed");
});

test("a hidden catalog reconnects a pending currency update while preserving its display and locking the wishlist", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  chooseCurrencies(ctx,"gb",["us"]);
  ctx.snapshots.push({state:"running",message:"Checking",items:[],rates:[],warnings:[],catalogs:{}});
  ctx.get("update-currencies").listeners.click(); await settle();
  ctx.get("wishlist-tab").listeners.click();
  const restored = creatorSetup(Object.fromEntries(ctx.storage),"developer",false,[{state:"running",message:"Checking",items:[],rates:[],warnings:[],catalogs:{}}]);
  restored.ready(); await settle();
  assert.equal(JSON.parse(restored.storage.get("polisher-developer-job")).home,"pl");
  assert.equal(restored.run("comparisonCoordinator.busy"),true);
  assert.equal(restored.get("analyze").disabled,true);
  assert.equal(restored.calls.some(c => c.path === "/api/jobs" || c.path === "/api/creator-jobs"),false);
  restored.snapshots.push({state:"complete",message:"Done",items:[game("1","Switched")],rates:[],warnings:[],catalogs:{}});
  await [...restored.timers.values()].at(-1)(); await settle();
  assert.equal(JSON.parse(restored.storage.get("polisher-developer-job")).home,"gb");
});
