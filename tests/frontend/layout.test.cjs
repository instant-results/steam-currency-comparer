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

test("Top fades in with the pinned row and returns to the summary without scrolling sideways", () => {
  let scroll;
  const ctx = setup({}, {window:{scrollY:900, scrollTo: options => { scroll = options; }}});
  const summary = new Element("div"), row = new Element("tr"), cell = new Element("th");
  cell.className = "pinned-game";
  row.append(cell);
  summary.className = "summary";
  summary.getBoundingClientRect = () => ({top:-420});
  ctx.get("wishlist-panel").append(summary);
  const refresh = ctx.run('comparisonJump($("wishlist-panel"), null, false)');
  refresh(row, -10);
  const button = cell.firstElementChild;
  assert.equal(button.querySelector(".jump-icon").attributes["aria-hidden"], "true");
  assert.equal(button.querySelector(".jump-label").textContent, "Go to top");
  assert.equal(button.querySelector(".jump-label-short").textContent, "Top");
  assert.equal(button.hidden, true);
  refresh(row, 180);
  assert.equal(button.style.opacity, "0.5");
  refresh(row, 480);
  assert.equal(button.style.opacity, "1");
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  button.listeners.click();
  assert.equal(scroll.top, 468);
  assert.equal(scroll.left, undefined);
  assert.equal(summary.focused, true);
  refresh(row, 0);
  assert.equal(button.hidden, true);
  assert.equal(cell.children.length, 1);
});

test("page scrolling leaves header placement to CSS and horizontal scrolling follows any surface", () => {
  const listeners = [];
  const ctx = setup({}, {window:{addEventListener:(name, handler) => { if (name === "scroll") listeners.push(handler); }}});
  const wrap = ctx.get("test-scroll"), rail = ctx.get("test-scrollbar"), shell = new Element("div");
  shell.append(rail);
  new Element("div").append(wrap);
  const table = wrap.querySelector("table"), row = new Element("tr");
  const head = new Element("thead"), body = new Element("tbody");
  head.rows = [{offsetHeight:70}, row];
  table.tHead = head; table.tBodies = [body];
  body.childElementCount = 5;
  wrap.getAttribute = () => "Scroll regional storefront comparisons";
  let top = 200;
  table.getBoundingClientRect = () => ({top});
  shell.offsetHeight = 30;
  shell.getBoundingClientRect = () => ({bottom:shell.offsetHeight});
  wrap.clientWidth = head.clientWidth = 900; head.scrollWidth = 2700; rail.clientWidth = 380;
  ctx.run('bindComparisonScroll("test", $("test-scroll"))');
  assert.equal(head.style.getPropertyValue("--heading-top"), "-40px");
  let writes = 0;
  head.style.setProperty = () => { writes++; };
  row.style.setProperty = () => { writes++; };
  top = -100;
  listeners.forEach(listener => listener());
  assert.equal(writes, 0);
  assert.equal(body.tabIndex, 0);
  rail.scrollLeft = 340; rail.listeners.scroll();
  assert.equal(head.scrollLeft, 340);
  assert.equal(body.scrollLeft, 340);
  body.scrollLeft = 420; body.listeners.scroll();
  assert.equal(head.scrollLeft, 420);
  assert.equal(rail.scrollLeft, 420);
  head.scrollLeft = 200; head.listeners.scroll();
  assert.equal(body.scrollLeft, 200);
  assert.equal(rail.scrollLeft, 200);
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
    assert.deepEqual(labels.children[foreignIndex].children[0].children.map(el => el.firstElementChild.dataset.sort), ["region-us", "region-de"]);
    assert.equal(labels.children[0].firstElementChild.dataset.sort, "name");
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
