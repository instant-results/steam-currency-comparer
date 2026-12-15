const assert = require("node:assert/strict");
const {test} = require("node:test");
const { Element, contentText } = require("./helpers/dom.cjs");
const { parseCsv, storefrontRegistry, allAlternatives, manyCurrencyGame } = require("./helpers/fixtures.cjs");
const { setup, settle, creatorSetup, chooseCurrencies, fullSetup } = require("./helpers/setup.cjs");

test("regional slots and best-offer placeholders keep all headers aligned even when offers are absent", () => {
  const ctx = setup(), regions = allAlternatives("pl"), row = manyCurrencyGame();
  delete row.best_offers.jp;
  ctx.run(`showBestOffers = true; lastRequest = {home:"pl",regions:${JSON.stringify(regions)}}; items = ${JSON.stringify([row])}; render();`);
  const rendered = ctx.get("rows").children[0], foreign = rendered.children[2];
  assert.equal(ctx.get("wishlist-storefront-headings").children.length,36);
  assert.equal(ctx.get("wishlist-table").style.getPropertyValue("--region-count"),"36");
  assert.equal(foreign.children[0].children.length,36);
  assert.equal(foreign.children[1].children.length,36);
  assert.deepEqual(foreign.children[0].children.map(el=>el.children[1].children[1].children[1].textContent),regions.map(id=>storefrontRegistry[id].currency));
  assert.match(contentText(foreign.children[1].children[regions.indexOf("jp")]),/Game only/);
  assert.match(rendered.children[0].className,/pinned-game/);
  assert.match(rendered.children[1].className,/pinned-home/);
  assert.match(rendered.children[3].className,/pinned-difference/);
  assert.match(contentText(rendered.children[3]),/Cheapest alternative storefront: United States/);
  ctx.run("showBestOffers = false; render();");
  assert.match(contentText(ctx.get("rows").children[0].children[3]), /Cheapest alternative storefront:/);
  const csv = parseCsv(ctx.run("buildCsv(false)"));
  assert.equal(csv.rows.length,37);
  assert.equal(csv.rows[0].comparison_storefronts,regions.join("; "));
  assert.equal(csv.rows.find(value=>value.storefront==="jp").best_offer_name,"");
});

test("sticky currency titles follow scrolling, refresh their labels, and stop at the comparison boundary", () => {
  const listeners = [];
  const ctx = setup({}, {window:{addEventListener:(name, handler) => { if (name === "scroll") listeners.push(handler); }}});
  const wrap = ctx.get("wishlist-scroll"), rail = ctx.get("wishlist-scrollbar"), shell = new Element("div");
  shell.append(rail);
  const table = wrap.querySelector("table"), source = table.querySelector(".storefront-label-cell .storefront-headings");
  let sourceTop = 200, areaBottom = 1000, clones = 0, sourceWidth = 720;
  let differenceLeft = 880, surfaceRight = 900;
  source.innerHTML = "USD EUR";
  source.cloneNode = () => { clones++; const copy = new Element("div"); copy.setAttribute("id", "wishlist-storefront-headings"); return copy; };
  table.classList.contains = () => false;
  table.style.setProperty("--region-count", "2");
  source.getBoundingClientRect = () => ({top:sourceTop,height:60,left:500-wrap.scrollLeft,right:500-wrap.scrollLeft+sourceWidth,width:sourceWidth});
  table.querySelector(".storefront-label-row .pinned-home").getBoundingClientRect = () => ({right:500});
  table.querySelector(".storefront-label-row .pinned-difference").getBoundingClientRect = () => ({left:differenceLeft});
  wrap.getBoundingClientRect = () => ({top:0,left:0,right:surfaceRight});
  wrap.closest = () => ({getBoundingClientRect:() => ({bottom:areaBottom})});
  shell.getBoundingClientRect = () => ({bottom:29,left:0});
  wrap.clientWidth = 900; wrap.scrollWidth = 2700; rail.clientWidth = 380;
  wrap.refreshScrollControls();
  const titles = shell.children[1];
  assert.equal(titles.hidden, true);
  assert.equal(titles.attributes["aria-hidden"], "true");
  assert.equal(titles.firstElementChild.attributes.id, undefined);
  assert.equal(titles.style.left,"500px");
  assert.equal(titles.style.width,"380px");
  assert.equal(titles.style.getPropertyValue("--region-width"),"360px");
  sourceTop = 20; listeners.forEach(listener => listener());
  assert.equal(titles.hidden, false);
  rail.scrollLeft = 340; rail.listeners.scroll();
  assert.equal(titles.firstElementChild.style.transform, "translateX(-340px)");
  assert.equal(clones, 1);
  source.innerHTML = "GBP JPY"; wrap.refreshScrollControls();
  assert.equal(clones, 2);
  assert.equal(titles.style.getPropertyValue("--region-count"), "2");
  areaBottom = 80; listeners.forEach(listener => listener());
  assert.equal(titles.hidden, true);
  // Currency context remains sticky even when all selected columns fit.
  areaBottom = 1000; wrap.scrollWidth = wrap.clientWidth; wrap.scrollLeft = 0;
  wrap.refreshScrollControls();
  assert.equal(rail.hidden, true);
  assert.equal(titles.hidden, false);
  // Three currencies fit inside a wider surface: stop at the actual Difference
  // cell rather than extending to the surface's far edge.
  sourceWidth = 510; differenceLeft = 1010; surfaceRight = 1400;
  table.style.setProperty("--region-count", "3");
  wrap.refreshScrollControls();
  assert.equal(titles.style.left,"500px");
  assert.equal(titles.style.width,"510px");
  assert.equal(titles.style.getPropertyValue("--region-width"),"170px");
  assert.equal(titles.firstElementChild.style.transform,"translateX(0px)");
});

test("top regional scrollbar preserves the table range and synchronizes dragging, table scrolling and layout changes", () => {
  const ctx = setup(), wrap = ctx.get("wishlist-scroll"), rail = ctx.get("wishlist-scrollbar");
  const shell = new Element("div"); shell.append(rail);
  wrap.clientWidth = 900; wrap.scrollWidth = 2700; rail.clientWidth = 380;
  wrap.refreshScrollControls();
  assert.equal(shell.hidden, false);
  assert.equal(ctx.get("wishlist-scrollbar-extent").style.width, "2180px");
  rail.scrollLeft = 650; rail.listeners.scroll();
  assert.equal(wrap.scrollLeft, 650);
  wrap.scrollLeft = 820; wrap.listeners.scroll();
  assert.equal(wrap.scrollLeft, 820);
  assert.equal(rail.scrollLeft, 820);
  // A late event from that assignment must not rewind the table.
  rail.listeners.scroll();
  assert.equal(wrap.scrollLeft, 820);
  wrap.scrollLeft = 1800; wrap.listeners.scroll();
  assert.equal(rail.scrollLeft, 1800);
  // Resizing/selection changes recompute the proxy range from actual overflow.
  wrap.scrollLeft = 0; wrap.scrollWidth = wrap.clientWidth;
  wrap.refreshScrollControls();
  assert.equal(shell.hidden, false);
  assert.equal(rail.hidden, true);
  assert.equal(ctx.get("wishlist-scrollbar-extent").style.width, "380px");
  assert.equal(rail.scrollLeft, 0);
});

for (const kind of ["developer", "publisher"]) test(`${kind} top scrollbar follows catalog drags and optional credit layout`, async () => {
  const ctx = creatorSetup({}, kind, false, [], false, null, true);
  ctx.get("creators-tab").listeners.click(); await settle();
  const wrap = ctx.get("creator-columns-scroll"), rail = ctx.get(kind + "s-scrollbar");
  const shell = new Element("div"); shell.append(rail);
  wrap.clientWidth = 900; wrap.scrollWidth = 2700; rail.clientWidth = 380;
  wrap.refreshScrollControls();
  rail.scrollLeft = 340; rail.listeners.scroll(); wrap.listeners.scroll();
  const catalog = ctx.group().children[1].children[0];
  assert.equal(catalog.scrollLeft, 340);
  catalog.scrollLeft = 680; catalog.listeners.scroll();
  assert.equal(wrap.scrollLeft, 680);
  assert.equal(rail.scrollLeft, 680);
  ctx.get("creator-show-credits").checked = true;
  ctx.get("creator-show-credits").listeners.change();
  assert.equal(rail.scrollLeft, 680);
  // A delayed proxy event remains harmless after catalog synchronization.
  rail.listeners.scroll();
  assert.equal(catalog.scrollLeft, 680);
});

test("uncompared default offers retain 36 separate best-offer slots and pinned difference", () => {
  const ctx = setup(), row = manyCurrencyGame(); delete row.comparison; delete row.best_offer_comparison;
  row.skipped = {category:"temporary_failure",reason:"One storefront failed"};
  ctx.run(`showBestOffers = true; lastRequest = {home:"pl",regions:${JSON.stringify(allAlternatives("pl"))}}; items=${JSON.stringify([row])}; render();`);
  const rendered = ctx.get("rows").children[0];
  assert.equal(rendered.children.length,4);
  assert.equal(rendered.children[2].children[0].children.length,36);
  assert.equal(rendered.children[2].children[1].children.length,36);
  assert.match(rendered.children[3].className,/pinned-difference/);
  assert.equal(parseCsv(ctx.run("buildCsv(false)")).rows.length,37);
});

for (const kind of ["developer", "publisher"]) test(`${kind} headers separate fixed group labels from scrolling currencies with either credit layout`, async () => {
  const ctx = creatorSetup({}, kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  for (const credits of [false, true]) {
    ctx.get("creator-show-credits").checked = credits;
    ctx.get("creator-show-credits").listeners.change();
    const foreignIndex = credits ? 3 : 2;
    const head = ctx.get("creator-columns-head");
    assert.equal(head.children.length, 2);
    const group = head.children[0].children[foreignIndex];
    assert.match(group.className, /storefront-group-heading/);
    assert.equal(group.children.length, 1);
    assert.equal(group.children[0].children[0].textContent, "OTHER STOREFRONTS");
    assert.equal(group.children[0].children[1].textContent, "CONVERTED TO PLN");
    const labels = head.children[1];
    assert.equal(labels.className, "storefront-label-row");
    assert.equal(labels.children.length, credits ? 5 : 4);
    assert.deepEqual(labels.children[foreignIndex].children[0].children.map(el => el.textContent), ["USD", "EUR"]);
    assert.equal(labels.children[0].attributes["aria-hidden"], "true");
    // Each catalog keeps the same two-level accessible headings as the shared header.
    const accessibleHead = ctx.group().children[1].children[0].children[0].children[1];
    assert.equal(accessibleHead.children.length, 2);
    assert.equal(accessibleHead.children[1].children.length, labels.children.length);
    assert.equal(accessibleHead.children[1].children[foreignIndex].children[0].children.length, 2);
  }
});

for (const kind of ["developer","publisher"]) test(`${kind} full comparisons preserve statistics, credits, scroll synchronization and exports`, async () => {
  const ctx = fullSetup({},kind); chooseCurrencies(ctx,"pl",allAlternatives("pl"));
  ctx.snapshots.push({state:"complete",message:"Done",items:["1","2","3"].map(id=>manyCurrencyGame("pl",allAlternatives("pl"),id)),rates:[],warnings:[],catalogs:{}});
  ctx.get("creators-tab").listeners.click(); await settle();
  const header = ctx.get("creator-columns-head").children[0];
  assert.equal(header.children[2].children.length,1);
  assert.match(header.children[2].className,/storefront-group-heading/);
  const currencyRow = ctx.get("creator-columns-head").children[1];
  assert.equal(currencyRow.children[2].children[0].children.length,36);
  assert.equal(ctx.body().children[0].children[2].children[0].children.length,36);
  assert.equal(ctx.group().children[0].children[1].children[0].tagName,"details");
  assert.match(ctx.group().children[0].children[1].children[0].children[0].textContent,/36 currencies/);
  ctx.get("creator-show-credits").checked = true; ctx.get("creator-show-credits").listeners.change();
  assert.equal(ctx.body().children[0].children.length,5);
  assert.match(ctx.body().children[0].children[2].className,/pinned-home/);
  ctx.get("creator-columns-scroll").scrollLeft = 170;
  ctx.get("creator-columns-scroll").listeners.scroll();
  assert.equal(ctx.get("creator-columns-scroll").scrollLeft,170);
  assert.equal(ctx.group().children[1].children[0].scrollLeft,170);
  // A follower event can arrive after the next animation frame advances the master.
  ctx.get("creator-columns-scroll").scrollLeft = 175;
  ctx.group().children[1].children[0].listeners.scroll();
  ctx.group().children[1].children[0].listeners.scroll();
  assert.equal(ctx.get("creator-columns-scroll").scrollLeft,175);
  ctx.get("creator-columns-scroll").listeners.scroll();
  assert.equal(ctx.group().children[1].children[0].scrollLeft,175);
  const overview = ctx.group().children[0].children[1].children[0];
  overview.open = true; overview.listeners.toggle();
  ctx.get("creator-show-credits").listeners.change();
  assert.equal(ctx.group().children[0].children[1].children[0].open,true);
  ctx.run('downloadCsv = value => {window.csv = value;}'); ctx.get("creators-export").listeners.click();
  assert.equal(parseCsv(ctx.run("window.csv")).rows.length,111);
  const restored = fullSetup(Object.fromEntries(ctx.storage),kind); restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-show-credits").checked,true);
  assert.equal(restored.body().children[0].children[3].children[0].children.length,36);
  assert.equal(restored.group().children[0].children[1].children[0].open,true);
});

 test("removal history retains 10,000 IDs and rejects overflow without hiding a row", () => {
  const ctx = creatorSetup();
  ctx.run(`window.removalError = ""; window.limitRemovals = createTitleRemovals("limit",()=>{},()=>{},text=>window.removalError=text);
    window.limitRemovals.restore({removed:Array.from({length:10000},(_,i)=>String(i+1))});`);
  assert.equal(ctx.run("window.limitRemovals.serialize().removed.length"),10000);
  ctx.run('window.limitRemovals.remove("10001","Overflow",{item:{app_id:"10001"}})');
  assert.equal(ctx.run('window.limitRemovals.has("10001")'),false);
  assert.match(ctx.run("window.removalError"),/10,000/);
 });
