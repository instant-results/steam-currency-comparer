const assert = require("node:assert/strict");
const {test} = require("node:test");
const { Element, contentText } = require("./helpers/dom.cjs");
const { game, skipped, parseCsv, offerFixture } = require("./helpers/fixtures.cjs");
const { setup, settle, creatorSetup, chooseCurrencies } = require("./helpers/setup.cjs");

function offerHelpFixture(ctx, control = "show-best-offers", anchor = {left:100,top:100,bottom:124,width:24}, box = {width:280,height:160}) {
  const button = ctx.get(control + "-info"), popup = ctx.get(control.replace("show-best-offers", "best-offers-help"));
  button.getBoundingClientRect = () => anchor;
  popup.getBoundingClientRect = () => box;
  ctx.run("window.innerWidth = 1440; window.innerHeight = 900");
  return {button, popup};
}

for (const control of ["show-best-offers","developers-show-best-offers","publishers-show-best-offers","library-show-best-offers"]) test(`${control} information opens independently from the saved checkbox setting`, () => {
  const ctx = creatorSetup(), {button,popup} = offerHelpFixture(ctx,control);
  assert.equal(popup.hidden,true);
  button.listeners.click();
  assert.equal(popup.hidden,false);
  assert.equal(button.attributes["aria-expanded"],"true");
  assert.equal(ctx.get(control).checked,false);
  assert.equal(ctx.run("showBestOffers"),false);
  assert.equal(ctx.calls.length,0);
  assert.equal(ctx.get(popup.id + "-close").focused,true);
  ctx.get(popup.id + "-close").listeners.click();
  assert.equal(popup.hidden,true);
  assert.equal(button.focused,true);
  button.listeners.click();
  button.listeners.click();
  assert.equal(popup.hidden,true);
  assert.equal(button.attributes["aria-expanded"],"false");
});

test("offer information persists through outside clicks and focus changes until Escape", () => {
  const ctx = creatorSetup(), {button,popup} = offerHelpFixture(ctx);
  button.listeners.click();
  ctx.dispatchDocument("click",{target:button});
  ctx.dispatchDocument("click",{target:popup});
  assert.equal(popup.hidden,false);
  ctx.dispatchDocument("click",{target:ctx.get("search")});
  assert.equal(popup.hidden,false);
  ctx.dispatchDocument("focusin",{target:ctx.get("search")});
  assert.equal(popup.hidden,false);
  let prevented=false;
  ctx.dispatchDocument("keydown",{key:"Escape",preventDefault(){prevented=true;}});
  assert.equal(popup.hidden,true);
  assert.equal(button.focused,true);
  assert.equal(prevented,true);
});

test("only one offer explanation is open and its rectangle stays within the viewport", () => {
  const ctx = creatorSetup(), first = offerHelpFixture(ctx), second = offerHelpFixture(ctx,"developers-show-best-offers",{left:300,top:230,bottom:254,width:24},{width:272,height:160});
  ctx.run("window.innerWidth = 320; window.innerHeight = 300");
  first.button.listeners.click(); second.button.listeners.click();
  assert.equal(first.popup.hidden,true);
  assert.equal(first.button.attributes["aria-expanded"],"false");
  assert.equal(second.popup.hidden,false);
  assert.equal(second.popup.style.width,"272px");
  assert.equal(second.popup.style.left,"24px");
  assert.equal(second.popup.style.top,"54px");
});

test("offer help centers on its trigger, uses document coordinates and only repositions on resize", () => {
  const events = new Map();
  const ctx = setup({}, {window:{addEventListener:(name,callback)=>events.set(name,callback)}});
  const anchor = {left:500,top:100,bottom:124,width:24};
  const {button,popup} = offerHelpFixture(ctx,"show-best-offers",anchor);
  ctx.run("window.scrollY = 600");
  button.listeners.click();
  assert.equal(popup.style.left,"372px");
  assert.equal(popup.style.top,"740px");
  ctx.run("window.innerWidth = 320"); events.get("resize")();
  assert.equal(popup.hidden,false);
  assert.equal(popup.style.width,"272px");
  assert.equal(popup.style.left,"24px");
  anchor.top = -500; anchor.bottom = -476;
  ctx.run("window.scrollY = 1200");
  assert.equal(popup.hidden,false);
  assert.equal(popup.style.top,"740px");
});

test("open offer help follows its trigger when currency setup moves the results offscreen", () => {
  let layoutChanged;
  class ResizeObserver {
    constructor(callback) { layoutChanged = callback; }
    observe() {}
    disconnect() {}
  }
  const ctx = setup({}, {ResizeObserver});
  const anchor = {left:500,top:100,bottom:124,width:24};
  const {button,popup} = offerHelpFixture(ctx,"show-best-offers",anchor);
  button.listeners.click();
  assert.equal(popup.style.top,"140px");
  anchor.top += 1000; anchor.bottom += 1000; layoutChanged();
  assert.equal(popup.hidden,false);
  assert.equal(popup.style.top,"1140px");
  anchor.top -= 1000; anchor.bottom -= 1000; layoutChanged();
  assert.equal(popup.style.top,"140px");
});

test("offer help preserves above-trigger placement during offscreen layout and viewport changes", () => {
  let layoutChanged;
  const events = new Map();
  class ResizeObserver {
    constructor(callback) { layoutChanged = callback; }
    observe() {}
    disconnect() {}
  }
  const ctx = setup({}, {ResizeObserver,window:{addEventListener:(name,callback)=>events.set(name,callback)}});
  const anchor = {left:500,top:700,bottom:724,width:24};
  const {button,popup} = offerHelpFixture(ctx,"show-best-offers",anchor);
  button.listeners.click();
  assert.equal(popup.style.top,"524px");
  anchor.top += 1000; anchor.bottom += 1000; layoutChanged();
  assert.equal(popup.style.top,"1524px");
  ctx.run("window.innerHeight = 600"); events.get("resize")();
  assert.equal(popup.style.top,"1524px");
  assert.equal(popup.hidden,false);
});

test("regular prices omit the sale note while discounts and missing details stay visible", () => {
  const {run} = setup();
  assert.equal(run('saleNote({base_amount:10,discount_percent:50}, "USD").children[0].textContent'), "−50%");
  assert.equal(run('saleNote({amount:10,base_amount:10,discount_percent:0}, "USD").children.length'), 0);
  assert.equal(run('saleNote({}, "USD").children[0].textContent'), "Sale details unavailable");
});


test("regular prices use the current display unit and convert the original base amount at the storefront rate", () => {
  const ctx = setup(), item = game("1", "Discounted");
  Object.assign(item.comparison.home_price, {amount:59.70, base_amount:199, discount_percent:70});
  Object.assign(item.comparison.alternatives[0], {
    original_amount:38.99, amount_in_home:161.64, base_amount:59.99, rate_to_home:4.1456, discount_percent:35
  });
  ctx.run(`items=${JSON.stringify([item])}; render();`);
  const [, home, foreign] = ctx.get("rows").children[0].children;
  assert.equal(home.querySelector(".regular-prices").children[0].textContent, "199.00 zł");
  const [badge, regular] = foreign.querySelector(".sale-note").children;
  assert.equal(badge.textContent, "−35%");
  assert.deepEqual(regular.children.map(el => el.textContent), ["248.69 zł", "59.99 USD"]);
});

test("paired offers show both regular game prices and keep the bundle comparison explicit", () => {
  const ctx = setup(), item = offerFixture();
  item.comparison.alternatives[0].discount_percent = 50;
  ctx.run(`showBestOffers=true; items=${JSON.stringify([item])}; render();`);
  for (const mode of ["game", "best"]) {
    ctx.run(`primaryOfferMode="${mode}"; render();`);
    const [primary, secondary] = ctx.get("rows").children[0].children[2].children;
    const [gamePrices, offer] = mode === "game" ? [primary, secondary] : [secondary, primary];
    assert.deepEqual(gamePrices.querySelector(".regular-prices").children.map(el => el.textContent), ["200.00 zł", "50.00 USD"]);
    assert.equal(offer.querySelector(".regular-prices"), null);
    assert.match(contentText(offer), /vs game normally 50.00 USD/);
  }
});

test("discount distinctions use known values and include sale versus no sale", () => {
  const {run} = setup();
  const check = values => run(`hasDifferentDiscounts({home_price:{discount_percent:${values[0]}},alternatives:[${values.slice(1).map(v => `{discount_percent:${v}}`).join(",")}]})`);
  assert.equal(check([0,50]), true);
  assert.equal(check([50,50]), false);
  assert.equal(check([null,0]), false);
  assert.equal(check([null,25,50]), true);
  assert.equal(run("hasDifferentDiscounts(null)"), false);
});

test("discount filter and badge distinguish mismatches and preserve search", () => {
  const {get,run} = setup();
  const mismatch = game("1", "Alpha");
  mismatch.comparison.home_price.discount_percent = 0;
  mismatch.comparison.alternatives[0].discount_percent = 50;
  run(`items = ${JSON.stringify([mismatch,game("2","Beta"),skipped("3","temporary_failure")])}; discountFilter = "discounts"; render();`);
  assert.deepEqual(get("rows").children.map(row => row.dataset.appId), ["1"]);
  const badge = get("rows").children[0].querySelector(".regional-discount-badge");
  assert.equal(badge.textContent, "Different regional discounts");
  assert.match(badge.title, /PL: 0% off.*US: 50% off/);
  get("search").value = "Beta"; run("render()");
  assert.equal(get("rows").children.length, 0);
});

test("percentage uses cheapest converted final price and handles a zero reference", () => {
  const {get,run} = setup();
  const label = (home, prices) => run(`percentageLabel(percentageDifference({home_price:{amount:${home}},alternatives:${JSON.stringify(prices.map(amount_in_home => ({amount_in_home})))}}))`);
  assert.equal(label(125,[150,100]), "+25.0%");
  assert.equal(label(80,[100,150]), "−20.0%");
  assert.equal(label(100,[100]), "0.0%");
  assert.equal(label(0,[100]), "−100.0%");
  assert.equal(label(10,[0]), "Percentage unavailable");
  assert.equal(label(0,[0]), "Percentage unavailable");
  assert.equal(label(99.999,[100]), "0.0%");
  run(`items = ${JSON.stringify([game("1","Alpha")])}; render();`);
  const difference = get("rows").children[0].children[3];
  assert.equal(difference.textContent, "−10.00 zł");
  assert.equal(difference.children[0].textContent, "−50.0%");
});

test("price tooltips show standalone provenance for baseline and combined calculation for alternatives", () => {
  const {get, run} = setup();
  const item = {
    app_id: "1",
    name: "Test Game",
    source_summary: "cache 1, live 1",
    comparison: {
      home_price: { amount: 10, source: "cache" },
      alternatives: [{ region: "us", original_amount: 5, currency: "USD", rate_to_home: 4, amount_in_home: 20, source: "live" }],
      is_fair: true,
    }
  };
  run(`items = ${JSON.stringify([item])}; render();`);
  const row = get("rows").children[0];
  const titleCell = row.children[0];
  assert.equal(titleCell.children.find(c => c.className === "game-meta"), undefined);
  const homeCell = row.children[1];
  assert.equal(homeCell.title, "cached");
  const altSpan = row.children[2].children[0].children[0];
  assert.equal(altSpan.title, "5.00 USD × 4 · live");
});

for (const kind of ['developer','publisher']) test(`${kind} primary prices drive filters and statistics without refetching`, async () => {
  const item=offerFixture(); item.best_offers.us.price.amount=2;
  const ctx=creatorSetup({},kind,false,[{state:'complete',message:'Done',items:[item],rates:[],warnings:[],
    catalogs:{studio:{products:[{app_id:item.app_id,name:item.name}],next_start:1,has_more:false,total:1}}}]);
  chooseCurrencies(ctx,'pl',['us']);
  ctx.get('creators-tab').listeners.click(); await settle();
  const statistics=()=>contentText(ctx.group().children[0].children[1]);
  const before=statistics(), count=ctx.calls.length;
  ctx.get('creator-filter-fair').listeners.click();
  assert.equal(ctx.body().children.length,1);
  ctx.get('show-best-offers').checked=true;ctx.get('show-best-offers').listeners.change();
  assert.equal(statistics(),before);
  ctx.get('show-best-offers-best').checked=true;ctx.get('show-best-offers-best').listeners.change();
  assert.equal(ctx.body().children.length,0);
  assert.notEqual(statistics(),before);
  const metric = ctx.group().children[0].children[1].children[0];
  assert.equal(metric.children[1].textContent, "+149.9%");
  assert.equal(metric.children[3].children[1].textContent, "+149.9%");
  ctx.get('creator-filter-expensive').listeners.click();
  assert.equal(ctx.body().children.length,1);
  assert.equal(ctx.calls.length,count);
});

test('new loading requests capture the chosen primary basis independently from order', async () => {
  const ctx=creatorSetup({'polisher-best-offers':'true','polisher-primary-offer':'best'});
  ctx.get('wishlist-order').value='discount';ctx.ready();await settle();
  ctx.get('retry').listeners.click(); await settle();
  const started=ctx.calls.find(call=>call.path==='/api/jobs');
  assert.equal(started.body.order,'discount');
  assert.equal(started.body.offer_basis,'best');
  assert.equal(ctx.run('lastRequest.offer_basis'),'best');
});

test("primary preference is conditional, persists across tabs, and changes prices without requests", () => {
  const values = new Map();
  const storage = {getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value)};
  const ctx = setup({}, {sessionStorage:storage}), item = offerFixture();
  item.best_offers.us.price.amount = 2; // Default comparison is fair; selected offers are pricier at home.
  ctx.run(`items=${JSON.stringify([item])}; render();`);
  assert.equal(ctx.get("show-best-offers-priority").hidden,true);
  ctx.get("show-best-offers").checked=true; ctx.get("show-best-offers").listeners.change();
  assert.equal(ctx.get("show-best-offers-priority").hidden,false);
  ctx.get("show-best-offers-best").checked=true; ctx.get("show-best-offers-best").listeners.change();
  assert.equal(ctx.run('selectedOfferBasis()'), 'best');
  assert.equal(ctx.run('displayItem(items[0],"pl",["us"]).comparison.is_fair'),false);
  assert.equal(ctx.get("count-total").textContent,1);
  assert.equal(ctx.get("developers-show-best-offers-best").checked,true);
  assert.equal(ctx.run('items[0].comparison.home_price.amount'),79.99);
  const csv=parseCsv(ctx.run('buildPriceCsv(items,"pl",[],{regions:["us"]})'));
  assert.equal(csv.rows[0].final_price,'79.99');
  assert.equal(csv.rows[0].primary_final_price,'19.99');
  assert.equal(csv.rows[0].primary_offer_id,'22978');
  assert.equal(csv.rows[0].primary_discount_is_effective,'true');
  assert.equal(Number(csv.rows[0].primary_discount_percent),80.01);
  assert.equal(values.get('polisher-primary-offer'),'best');
  const restored=setup({}, {sessionStorage:storage});
  assert.equal(restored.run('selectedOfferBasis()'),'best');
  ctx.get("show-best-offers").checked=false; ctx.get("show-best-offers").listeners.change();
  assert.equal(ctx.run('selectedOfferBasis()'),'game');
  assert.equal(ctx.get("show-best-offers-priority").hidden,true);
});

test("paired rows sort and filter only by the primary and removal/Undo keeps the group whole", async () => {
  const ctx=setup(), bundle=offerFixture(), ordinary=game('2','Other game');
  bundle.best_offers.pl.price.amount=5;
  ctx.run(`showBestOffers=true; items=${JSON.stringify([bundle,ordinary])}; sort='home'; direction=1; render();`);
  assert.deepEqual(ctx.get('rows').children.map(row=>row.dataset.appId),['2','330020']);
  ctx.run('primaryOfferMode="best"; render();');
  assert.deepEqual(ctx.get('rows').children.map(row=>row.dataset.appId),['330020','2']);
  assert.equal(ctx.get('rows').children.length,2);
  ctx.run('filter="expensive"; render();');
  assert.equal(ctx.get('rows').children.length,0);
  ctx.run('primaryOfferMode="game"; filter="all"; render(); primaryOfferMode="best"; render();');
  // One title owns the entire paired row, including CSV and Undo.
  ctx.run('removeWishlistTitle("330020");');
  assert.equal(ctx.get('rows').children.length,1);
  assert.doesNotMatch(ctx.run('buildCsv(false)'),/Complete Edition/);
  ctx.get('removal-notices').children[0].children[1].listeners.click(); await settle();
  assert.equal(ctx.get('rows').children.length,2);
  assert.match(contentText(ctx.get('rows').children[0]),/Complete Edition/);
});

test("regional selection falls back to game prices and effective discounts never borrow bundle percentages", () => {
  const ctx=setup(), item=offerFixture();
  item.comparison.home_price={amount:60,base_amount:100,currency:'PLN'};
  item.best_offers.pl.price={amount:45,base_amount:50,discount_percent:10,currency:'PLN'};
  item.best_offers.us.price.amount=30; // More expensive than the game.
  ctx.run(`showBestOffers=true; primaryOfferMode='best'; lastRequest={home:'pl',regions:['us']}; items=${JSON.stringify([item])}; render();`);
  assert.equal(ctx.run('offerGroup(items[0],"pl",["us"]).primary.us.kind'),'game');
  assert.ok(Math.abs(ctx.run('displayItem(items[0],"pl",["us"]).comparison.home_price.discount_percent')-55)<1e-10);
  assert.match(contentText(ctx.get('rows').children[0]),/55% effective/);
  assert.match(contentText(ctx.get('rows').children[0]),/Game price/);
  ctx.run('items[0].comparison.home_price.base_amount=null; render();');
  assert.match(contentText(ctx.get('rows').children[0]),/Effective discount unavailable/);
  assert.equal(ctx.run('displayItem(items[0],"pl",["us"]).comparison.home_price.discount_percent'),null);
});

test("partial defaults remain visible and a selected offer can rescue an uncompared title", () => {
  const ctx=setup(), item=offerFixture();
  item.default_prices={pl:{amount:60,base_amount:100,currency:'PLN'}};
  delete item.comparison;
  item.skipped={category:'no_regional_price',reason:'No game price in US'};
  ctx.run(`showBestOffers=true; primaryOfferMode='best'; lastRequest={home:'pl',regions:['us']}; items=${JSON.stringify([item])}; render();`);
  assert.equal(ctx.get('rows').children.length,1);
  assert.equal(ctx.run('displayItem(items[0],"pl",["us"]).comparison.home_price.amount'),19.99);
  assert.match(contentText(ctx.get('rows').children[0]),/60.00/);
});

test("regional headings identify the country while rows retain converted and original prices separately", () => {
  const ctx = setup();
  const headings = ctx.run('["us", "de"].map(region => storefrontHeading(region))');
  assert.equal(headings[0].children[0].textContent, "USD");
  assert.equal(headings[0].children[1].textContent, "United States " + String.fromCharCode(183) + " US");
  const item = game("1", "Original prices");
  item.comparison.alternatives[0].original_amount = 12345.67;
  ctx.run(`items = ${JSON.stringify([item])}; render();`);
  const slot = ctx.get("rows").children[0].children[2].children[0].children[0];
  const line = slot.children[0];
  assert.equal(line.className, "regional-price-line");
  assert.equal(line.children[0].textContent, "20.00 zł");
  assert.equal(line.children[1].children[0].textContent, "12,345.67");
  assert.equal(line.children[1].children[1].textContent, "USD");
  assert.equal(line.children[1].children[1].className, "original-price-currency");
  item.comparison.alternatives[0].original_amount = 0;
  ctx.run(`items = ${JSON.stringify([item])}; render();`);
  assert.equal(ctx.get("rows").children[0].children[2].children[0].children[0].children[0].children[1].children[0].textContent, "0.00");
});

test("best offers show their own original price and omit country-code prefixes", () => {
  const ctx = setup(), item = offerFixture();
  ctx.run(`showBestOffers = true; items = ${JSON.stringify([item])}; render();`);
  const offer = ctx.get("rows").children[0].children[2].children[1].children[0];
  assert.equal(offer.children[0].textContent, "Steam best offer");
  assert.equal(offer.children[1].children[0].textContent, "20.00 zł");
  assert.equal(offer.children[1].children[1].children[0].textContent, "5.00");
  assert.equal(offer.children[1].children[1].children[1].textContent, "USD");
});

test("best-offer bands compensate for wrapped defaults and can shrink again after resizing", () => {
  const ctx = setup(), table = ctx.get("alignment-table"), row = new Element("tr");
  const heights = [{top:100,label:36,value:21,name:42}, {top:74,label:18,value:42,name:14}, {top:80,label:18,value:54,name:0}];
  const blocks = heights.map(metrics => {
    const block = new Element("div"), fields = {};
    for (const band of ["label", "value", "name"]) if (metrics[band]) {
      const field = new Element("span");
      field.getBoundingClientRect = () => ({top:metrics.top,height:metrics[band]});
      fields[`.offer-${band}`] = field;
    }
    block.querySelector = selector => fields[selector] || null;
    return block;
  });
  table.getBoundingClientRect = () => ({width:1000});
  table.querySelectorAll = () => [row]; row.querySelectorAll = () => blocks;
  ctx.run('showBestOffers = true; alignBestOffers(document.getElementById("alignment-table"));');
  assert.equal(row.style.getPropertyValue("--offer-label-height"), "36px");
  assert.equal(row.style.getPropertyValue("--offer-value-height"), "54px");
  assert.equal(row.style.getPropertyValue("--offer-name-height"), "42px");
  assert.deepEqual(blocks.map(block => block.style.getPropertyValue("--offer-align-offset")), ["0px", "26px", "20px"]);
  for (const metric of heights) Object.assign(metric, {top:90,label:18,value:21,name:14});
  ctx.run('alignBestOffers(document.getElementById("alignment-table"));');
  assert.equal(row.style.getPropertyValue("--offer-label-height"), "18px");
  assert.equal(row.style.getPropertyValue("--offer-value-height"), "21px");
  assert.equal(row.style.getPropertyValue("--offer-name-height"), "14px");
  assert.deepEqual(blocks.map(block => block.style.getPropertyValue("--offer-align-offset")), ["0px", "0px", "0px"]);
});

test("best-offer layout coalesces renders and responds only to width changes", () => {
  const frames = [], observers = [];
  const ctx = setup({}, {requestAnimationFrame:callback => { frames.push(callback); return frames.length; },
    ResizeObserver:class { constructor(callback) { this.callback = callback; observers.push(this); } observe(target) { this.target = target; } }});
  const table = ctx.get("alignment-table");
  ctx.run('alignBestOffers = table => {table.alignments = (table.alignments || 0) + 1;}; scheduleOfferAlignment(document.getElementById("alignment-table")); scheduleOfferAlignment(document.getElementById("alignment-table"));');
  assert.equal(frames.length, 1);
  frames.shift()(); assert.equal(table.alignments, 1);
  const observer = observers.find(value => value.target === table);
  observer.callback([{contentRect:{width:1000}}]);
  assert.equal(frames.length, 1); frames.shift()();
  observer.callback([{contentRect:{width:1000}}]);
  assert.equal(frames.length, 0);
  observer.callback([{contentRect:{width:800}}]);
  assert.equal(frames.length, 1); frames.shift()();
  assert.equal(table.alignments, 3);
});

test("best-offer display controls restore, synchronize and persist one shared setting", () => {
  const values = new Map([["polisher-best-offers", "true"]]);
  const storage = {getItem:key => values.get(key) || null, setItem:(key,value) => values.set(key,value)};
  const ctx = setup({}, {sessionStorage:storage});
  const ids = ["show-best-offers", "developers-show-best-offers", "publishers-show-best-offers", "library-show-best-offers"];
  for (const id of ids) assert.equal(ctx.get(id).checked, true);
  ctx.get("publishers-show-best-offers").checked = false;
  ctx.get("publishers-show-best-offers").listeners.change();
  for (const id of ids) assert.equal(ctx.get(id).checked, false);
  assert.equal(ctx.run("showBestOffers"), false);
  assert.equal(values.get("polisher-best-offers"), "false");
  const restored = setup({}, {sessionStorage:storage});
  for (const id of ids) assert.equal(restored.get(id).checked, false);
});

test("the catalog-local best-offer control rerenders loaded offers without new requests", async () => {
  const item = offerFixture();
  const ctx = creatorSetup({}, "developer", false, [{state:"complete",message:"Done",items:[item],rates:[],warnings:[],
    catalogs:{studio:{products:[{app_id:item.app_id,name:item.name}],next_start:1,has_more:false,total:1}}}]);
  ctx.get("creators-tab").listeners.click(); await settle();
  const before = ctx.calls.length;
  ctx.get("developers-show-best-offers").checked = true;
  ctx.get("developers-show-best-offers").listeners.change();
  assert.match(contentText(ctx.body()), /Complete Edition/);
  assert.equal(ctx.get("show-best-offers").checked, true);
  assert.equal(ctx.get("publishers-show-best-offers").checked, true);
  assert.equal(ctx.calls.length, before);
  ctx.get("developers-show-best-offers").checked = false;
  ctx.get("developers-show-best-offers").listeners.change();
  assert.doesNotMatch(contentText(ctx.body()), /Complete Edition/);
  assert.equal(ctx.calls.length, before);
});

test("best-offer checkbox reveals separate offers without replacing default prices or changing counts", () => {
  const ctx=setup();const item=offerFixture();
  ctx.run(`items=${JSON.stringify([item])}; render();`);
  assert.equal(ctx.get("rows").children[0].children.length,4);
  const before=ctx.get("rows").children[0];
  assert.doesNotMatch(contentText(before),/Complete Edition/);
  ctx.get("show-best-offers").checked=true;ctx.get("show-best-offers").listeners.change();
  const row=ctx.get("rows").children[0];
  assert.equal(row.children.length,4);
  assert.match(contentText(row.children[1]),/79.99 zł/);
  assert.match(contentText(row.children[1]),/19.99 zł.*Complete Edition \(bundle\)/);
  assert.match(contentText(row.children[1]),/80.01% effective/);
  assert.equal(ctx.get("count-total").textContent,1);
  ctx.get("show-best-offers").checked=false;ctx.get("show-best-offers").listeners.change();
  assert.doesNotMatch(contentText(ctx.get("rows").children[0]),/Complete Edition/);
});

test("best-offer rendering retains columns when default offers are missing", () => {
  const ctx=setup();const item=offerFixture();delete item.comparison;item.skipped={reason:"No regional price",category:"no_regional_price"};
  ctx.run(`showBestOffers=true; items=${JSON.stringify([item])}; availability="all"; render();`);
  const row=ctx.get("rows").children[0];
  assert.equal(row.children.length,4);
  assert.match(contentText(row.children[3]),/Secondary comparison/);
});

for (const kind of ["developer","publisher"]) test(`${kind} best-offer toggle rerenders without requests and preserves optional credit column`, async () => {
  const ctx=creatorSetup({},kind);ctx.snapshots.push({state:"complete",message:"Done",items:[offerFixture()],rates:[],warnings:[],catalogs:{studio:{products:[{app_id:"330020",name:"Children of Morta"}],next_start:1,has_more:false,total:1}}});
  ctx.get("creators-tab").listeners.click();await settle();
  const calls=ctx.calls.length;
  ctx.get("show-best-offers").checked=true;ctx.get("show-best-offers").listeners.change();
  ctx.get("creator-show-credits").checked=true;ctx.get("creator-show-credits").listeners.change();
  assert.equal(ctx.calls.length,calls);
  const row=ctx.body().children.find(row=>row.dataset.appId==="330020");
  assert.equal(row.children.length,5);
  assert.match(contentText(row.children[2]),/Complete Edition/);
});

test("calculated discounts display whole percentages and approximation without changing Steam badges", () => {
  const ctx=setup();
  assert.equal(ctx.run('saleNote({amount:66.66,base_amount:100,discount_percent:33,discount_calculated:true},"PLN").children[0].textContent'),"≈−33%");
  assert.equal(ctx.run('saleNote({amount:66.66,base_amount:100,discount_percent:33},"PLN").children[0].textContent'),"−33%");
  assert.equal(ctx.run('saleNote({amount:99.5,base_amount:100,discount_percent:0,discount_calculated:true},"PLN").children[0].textContent'),"≈0%");
  assert.equal(ctx.run('saleNote({amount:66.66,base_amount:100,discount_percent:33.34},"PLN").children[0].textContent'),"≈−33%");
  assert.match(ctx.run('saleNote({amount:66.66,base_amount:100,discount_percent:33,discount_calculated:true},"PLN").children[0].title'), /Calculated by this app.*rounded down/);
  assert.equal(ctx.run('saleNote({amount:66.66,base_amount:100,discount_percent:33,discount_calculated:false},"PLN").children[0].title'), "Discount percentage provided by Steam.");
  assert.match(ctx.run('saleNote({amount:99.5,base_amount:100,discount_percent:0,discount_calculated:true},"PLN").children[0].title'), /Calculated by this app/);
  assert.match(ctx.run('saleNote({amount:66.66,base_amount:100,discount_percent:33.34},"PLN").children[0].title'), /Calculated by this app/);
  const item=offerFixture(); item.comparison.home_price.discount_calculated=true;
  item.best_offers.pl.price.discount_calculated=true;
  const csv=parseCsv(ctx.run(`buildPriceCsv(${JSON.stringify([item])},"pl",[])`));
  assert.equal(csv.rows[0].discount_calculated,"true");
  assert.equal(csv.rows[0].best_offer_discount_calculated,"true");
});

test("matching discounts require known equal percentages and include zero", () => {
  const {run} = setup();
  for (const [home, foreign, expected] of [[0,0,true],[25,25,true],[25,0,false],[0,null,false],[null,null,false]]) {
    const comparison = {home_price:{discount_percent:home}, alternatives:[{discount_percent:foreign}]};
    assert.equal(run(`hasSameDiscounts(${JSON.stringify(comparison)})`), expected);
  }
  assert.equal(run("hasSameDiscounts(null)"), false);
});
