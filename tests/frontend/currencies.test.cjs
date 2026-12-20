const assert = require("node:assert/strict");
const {test} = require("node:test");
const { Element, contentText } = require("./helpers/dom.cjs");
const {
  game, parseCsv, wishlistSnapshot, offerFixture, switchedWishlist, storefrontRegistry,
  allAlternatives, manyCurrencyGame,
} = require("./helpers/fixtures.cjs");
const {
  pageHtml, setup, settle, creatorSetup, chooseCurrencies, loadedWishlist, fullSetup,
} = require("./helpers/setup.cjs");

test("currency setup is labelled by its own heading and comparison steps are unnumbered", () => {
  assert.doesNotMatch(pageHtml, />\s*0[123]\s*\/\s/);
  const section = pageHtml.match(/<section\b[^>]*\saria-labelledby=["']currency-selection-summary["'][^>]*>([\s\S]*?)<\/section>/);
  assert.ok(section, "Expected a section labelled by the currency summary");
  assert.match(section[1], /<h2\b[^>]*\sid=["']currency-selection-summary["'][^>]*>/);
});

test("currency panel reopens without changing selections, displayed prices or starting work", async () => {
  const ctx = creatorSetup();
  ctx.snapshots.push(wishlistSnapshot()); ctx.ready(); await settle();
  assert.equal(ctx.get("currency-panel-body").hidden, true);
  assert.equal(ctx.get("currency-panel-toggle").attributes["aria-expanded"], "false");
  const calls = ctx.calls.length, prices = ctx.run("JSON.stringify(items)"), selected = ctx.run("JSON.stringify(currencySelection())");
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.get("currency-panel-body").hidden, false);
  assert.equal(ctx.get("currency-panel-toggle").textContent, "Cancel");
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.get("currency-panel-body").hidden, true);
  assert.equal(ctx.get("currency-panel-toggle").textContent, "Change currencies");
  assert.equal(ctx.run("JSON.stringify(items)"), prices);
  assert.equal(ctx.run("JSON.stringify(currencySelection())"), selected);
  assert.equal(ctx.calls.length, calls);
  assert.equal(ctx.get("update-currencies").hidden, true);
});

test("initialization holds leave setup open; each new run collapses once and can be reopened while locked", () => {
  const ctx = creatorSetup();
  ctx.get("currency-panel-body").hidden = false;
  ctx.run('const releasePanelHold = comparisonCoordinator.hold("setup-test")');
  assert.equal(ctx.get("currency-panel-body").hidden, false);
  ctx.run('releasePanelHold(); comparisonCoordinator.setBusy("publisher", true)');
  assert.equal(ctx.get("currency-panel-body").hidden, true);
  ctx.get("currency-panel-toggle").listeners.click();
  ctx.run('comparisonCoordinator.setBusy("publisher", true)');
  assert.equal(ctx.get("currency-panel-body").hidden, false);
  assert.ok(ctx.regions.every(el => el.disabled));
  assert.ok(ctx.radios.every(el => el.disabled));
  ctx.run('comparisonCoordinator.setBusy("publisher", false)');
  assert.equal(ctx.get("currency-panel-body").hidden, false);
  ctx.run('comparisonCoordinator.setBusy("wishlist", true)');
  assert.equal(ctx.get("currency-panel-body").hidden, true);
});

test("collapsed setup summarizes the selection separately from the displayed comparison, including empty/all choices", async () => {
  const ctx = creatorSetup({}, "developer", false, [], false, null, true);
  ctx.snapshots.push(wishlistSnapshot()); ctx.ready(); await settle();
  ctx.regions.forEach(el => el.checked = false);
  ctx.run('updateSelections({target:{name:"region"}})');
  assert.match(ctx.get("currency-selection-summary").textContent, /Selected: PLN · no comparison currencies/);
  assert.match(ctx.get("currency-update-help").textContent, /Displayed: PLN against USD and EUR/);
  assert.equal(ctx.get("wishlist-currencies").hidden, false);
  assert.equal(ctx.get("wishlist-currencies").textContent, "Displayed: PLN against USD and EUR");
  ctx.get("select-all-currencies").listeners.click();
  assert.equal(ctx.get("currency-selection-summary").textContent, "Selected: PLN against 36 storefronts");
  assert.equal(ctx.get("update-currencies").disabled, false);
  assert.equal(ctx.get("currency-panel-body").hidden, true);
});

test("currency summaries use conjunctions for pairs and commas with a final conjunction for longer named lists", () => {
  const ctx = creatorSetup({}, "developer", false, [], false, null, true);
  for (const [regions, expected] of [
    [[], "Selected: PLN · no comparison currencies"],
    [["us"], "Selected: PLN against USD"],
    [["us", "de"], "Selected: PLN against USD and EUR"],
    [["us", "de", "au"], "Selected: PLN against USD, EUR, and AUD"],
    [["us", "de", "au", "ca"], "Selected: PLN against USD, EUR, AUD, and CAD"],
    [["us", "de", "no", "au", "ca"], "Selected: PLN against 5 storefronts"],
  ]) {
    ctx.regions.forEach(el => el.checked = regions.includes(el.value));
    ctx.run('updateSelections({target:{name:"region"}})');
    assert.equal(ctx.get("currency-selection-summary").textContent, expected);
    if (regions.length) {
      assert.equal(ctx.run(`currencyLabel({home:"pl",regions:${JSON.stringify(regions)}})`), expected.replace("Selected: ", ""));
    }
  }
  assert.equal(ctx.calls.length, 0);
});

test("automatic currency collapse returns focus from hidden controls to its disclosure button", () => {
  const ctx = creatorSetup();
  ctx.get("currency-panel-body").append(ctx.get("currency-search"));
  ctx.run('document.activeElement = document.getElementById("currency-search"); comparisonCoordinator.setBusy("wishlist", true)');
  assert.equal(ctx.get("currency-panel-toggle").focused, true);
  assert.equal(ctx.get("currency-panel-body").hidden, true);
});

test("switching the baseline hides it from alternatives and updates the comparison legend", () => {
  const ui = selectionSetup();
  const region = code => ui.inputs.find(input => input.value === code);
  assert.equal(region("pl").closest().hidden, true);
  assert.equal(region("no").disabled, false);
  ui.chooseRegion("de", false);
  assert.equal(region("no").disabled, false);
  ui.chooseHome("us");
  assert.equal(region("us").checked, false);
  assert.equal(region("us").closest().hidden, true);
  assert.equal(ui.get("compare-legend").textContent, "Compare USD with");
});

test("GBP results and CSV keep their baseline while form selection changes", () => {
  const {get,run} = setup();
  assert.equal(run('restoreRequest({request:{identifier:"profile",home:"gb",regions:["no","pl"]}})'), true);
  const item = game("1","Game"); item.comparison.home_price = {region:"gb",currency:"GBP",amount:10}; item.comparison.alternatives[0].amount_in_home = 8;
  run(`items = ${JSON.stringify([item])}; render();`);
  assert.equal(get("rows").children[0].children[1].textContent, "10.00 GBP");
  assert.match(run('buildCsv(false)'), /baseline_currency/);
  assert.match(run('buildCsv(false)'), /"gb","GBP"/);
  run("updateSelections(); render()");
  assert.equal(get("difference-currency").textContent, "GBP");
  assert.equal(run('restoreRequest({request:{identifier:"profile",home:"gb",regions:["gb"]}})'), false);
  assert.equal(run('restoreRequest({request:{identifier:"profile",home:"gb",regions:["no","pl","us"]}})'), true);
});


function selectionSetup() {
  const codes = ["pl","us","de","no","gb"];
  const inputs = codes.map(value => { const el = new Element("input"); el.value = value; el.name = "region"; el.checked = ["us","de"].includes(value); const label = new Element("label"); el.closest = () => label; return el; });
  const homes = codes.map(value => { const el = new Element("input"); el.value = value; el.name = "home"; el.checked = value === "pl"; return el; });
  const ui = setup({'[name="region"]':inputs,'[name="home"]':homes,'[name="home"], [name="region"]':[...homes,...inputs]});
  return {...ui, inputs, homes,
    chooseHome(value) { const input = homes.find(el => el.value === value); homes.forEach(el => el.checked = el === input); input.listeners.change({target:input}); },
    chooseRegion(value, checked) { const input = inputs.find(el => el.value === value); assert.equal(input.disabled, false); input.checked = checked; input.listeners.change({target:input}); },
    selected() { return inputs.filter(el => el.checked).map(el => el.value); },
    caption() { return ui.get("welcome-currencies").children.map(el => el.textContent).join(" "); }
  };
}

test("baseline conflicts restore original choices across repeated switches", () => {
  const ui = selectionSetup();
  assert.equal(ui.caption(), "PLN ↔ USD ↔ EUR");
  ui.chooseHome("us"); assert.deepEqual(ui.selected(), ["de"]);
  assert.equal(ui.caption(), "USD ↔ EUR");
  ui.chooseHome("de"); assert.deepEqual(ui.selected(), ["us"]);
  ui.chooseHome("no"); assert.deepEqual(ui.selected(), ["us","de"]);
  ui.chooseHome("pl"); assert.deepEqual(ui.selected(), ["us","de"]);
  assert.equal(ui.caption(), "PLN ↔ USD ↔ EUR");
});

test("explicit replacement takes precedence over hidden preferences without a two-currency cap", () => {
  const ui = selectionSetup();
  ui.chooseHome("us"); ui.chooseRegion("gb", true);
  assert.deepEqual(ui.selected(), ["de","gb"]);
  ui.chooseHome("pl"); assert.deepEqual(ui.selected(), ["de","gb"]);
  assert.equal(ui.inputs.find(el => el.value === "us").disabled, false);
  ui.chooseRegion("us", true);
  assert.deepEqual(ui.selected(), ["us","de","gb"]);
  ui.chooseRegion("us", false);
  ui.chooseRegion("de", false); ui.chooseHome("no");
  assert.deepEqual(ui.selected(), ["gb"]);
  ui.chooseRegion("gb", false); ui.chooseHome("pl");
  assert.deepEqual(ui.selected(), []);
  assert.equal(ui.caption(), "PLN");
});

test("busy state preserves hidden preferences and restoration replaces old preferences", () => {
  const ui = selectionSetup(); ui.chooseHome("us");
  ui.run("setBusy(true)");
  assert.ok([...ui.inputs,...ui.homes].every(el => el.disabled));
  assert.equal(ui.get("wishlist-order").disabled, true);
  ui.run("setBusy(false)"); ui.chooseHome("pl");
  assert.equal(ui.get("wishlist-order").disabled, false);
  assert.deepEqual(ui.selected(), ["us","de"]);
  assert.equal(ui.run('restoreRequest({request:{identifier:"profile",home:"gb",regions:["no","pl"]}})'), true);
  assert.equal(ui.caption(), "GBP ↔ PLN ↔ NOK");
  ui.chooseHome("no"); assert.deepEqual(ui.selected(), ["pl"]);
  ui.chooseHome("de"); assert.deepEqual(ui.selected(), ["pl","no"]);
});

test("showRates displays publication date with retrieval hour and cache status", () => {
  const {get, run} = setup();
  run('showRates([{currency:"USD",rate_to_pln:4.1,effective_date:"2026-09-09",retrieved_at_utc:"2026-09-10T09:15:00Z",cache_status:"cache"}])');
  const lines = get("rates").children;
  assert.equal(lines.length, 1);
  assert.match(lines[0].children[0].children[0].textContent, /2026-09-09 \d{2}:\d{2} · cache/);
  assert.equal(lines[0].children[1].textContent, "4.10 PLN");
});

test("currency action is explicit, follows the active tab, and requires a valid changed selection", async () => {
  const ctx = await loadedWishlist();
  assert.equal(ctx.get("update-currencies").hidden, true);
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.get("update-currencies").hidden, false);
  assert.equal(ctx.get("update-currencies").disabled, true);
  chooseCurrencies(ctx,"gb",["us"]);
  assert.equal(ctx.get("update-currencies").disabled, false);
  assert.equal(ctx.calls.filter(c => c.path.endsWith("/currencies")).length,0);
  assert.match(ctx.get("currency-update-help").textContent,/Displayed: PLN/);
  chooseCurrencies(ctx,"gb",[]);
  assert.equal(ctx.get("update-currencies").disabled,true);
  chooseCurrencies(ctx,"gb",["us"]);
  ctx.get("creators-tab").listeners.click(); await settle();
  assert.match(ctx.get("currency-update-help").textContent,/Displayed: GBP/);
  ctx.get("wishlist-tab").listeners.click();
  assert.match(ctx.get("currency-update-help").textContent,/Displayed: PLN/);
});

test("currency actions follow edits, invalid choices and manual reversal", async () => {
  const ctx = await loadedWishlist();
  const toggle = ctx.get("currency-panel-toggle"), help = ctx.get("currency-edit-help");
  chooseCurrencies(ctx, "gb", ["no"]);
  assert.equal(toggle.textContent, "Cancel");
  assert.equal(help.hidden, true);
  chooseCurrencies(ctx, "pl", []);
  assert.equal(toggle.textContent, "Cancel");
  assert.equal(help.textContent, "Select at least one comparison currency.");
  assert.equal(ctx.get("update-currencies").disabled, true);
  chooseCurrencies(ctx, "pl", ["us", "de"]);
  assert.equal(toggle.textContent, "Cancel");
  assert.equal(help.hidden, true);
  assert.equal(ctx.get("update-currencies").disabled, true);
});

test("cancelling wishlist currency edits restores displayed selection without requests or result changes", async () => {
  const ctx = await loadedWishlist();
  const calls = ctx.calls.length, csv = ctx.run('buildCsv(false,"fixed")');
  chooseCurrencies(ctx,"gb",["no"]);
  assert.equal(ctx.get("update-currencies").hidden, false);
  assert.equal(ctx.get("update-currencies").disabled, false);
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.get("currency-panel-body").hidden, true);
  assert.equal(ctx.get("update-currencies").hidden, true);
  assert.equal(ctx.run("JSON.stringify(currencySelection())"), JSON.stringify({home:"pl",regions:["us","de"]}));
  assert.equal(ctx.run('buildCsv(false,"fixed")'),csv);
  assert.equal(ctx.calls.length,calls);
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.get("update-currencies").hidden, false);
  assert.equal(ctx.get("update-currencies").disabled, true);
  assert.equal(ctx.run("JSON.stringify(preferredComparisons)"),JSON.stringify(["us","de"]));
});

for (const kind of ["developer","publisher"]) test(`cancelling ${kind} currency edits restores that tab's displayed selection`, async () => {
  const ctx = creatorSetup({},kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  const displayed = ctx.run("JSON.stringify(window.creatorPane.currencyState())");
  const calls = ctx.calls.length;
  chooseCurrencies(ctx,"gb",["no"]);
  assert.equal(ctx.get("currency-panel-toggle").textContent, "Cancel");
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.run("JSON.stringify(currencySelection())"), displayed);
  assert.equal(ctx.get("update-currencies").hidden, true);
  assert.equal(ctx.calls.length,calls);
});

test("cancelling currency setup before any results restores its initial choices", () => {
  const ctx = creatorSetup();
  chooseCurrencies(ctx,"gb",["no"]);
  assert.equal(ctx.get("currency-panel-toggle").textContent, "Cancel");
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.run("JSON.stringify(currencySelection())"),JSON.stringify({home:"pl",regions:["us","de"]}));
  assert.equal(ctx.calls.length,0);
});

test("automatic currency-update collapse and hiding locked selectors retain the submitted selection", async () => {
  const ctx = await loadedWishlist();
  chooseCurrencies(ctx,"gb",["no"]);
  ctx.snapshots.push(switchedWishlist("running",{items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  const expected = JSON.stringify({home:"gb",regions:["no"]});
  assert.equal(ctx.get("currency-panel-body").hidden,true);
  assert.equal(ctx.get("update-currencies").hidden,true);
  assert.equal(ctx.run("JSON.stringify(currencySelection())"),expected);
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.get("update-currencies").disabled,true);
  assert.equal(ctx.get("currency-panel-toggle").textContent, "Cancel");
  assert.equal(ctx.get("currency-edit-help").hidden, true);
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(ctx.run("JSON.stringify(currencySelection())"),expected);
  assert.equal(JSON.stringify(ctx.calls.find(call=>call.path.endsWith("/currencies")).body),expected);
});

test("currency update reconnects after a transport failure without unlocking or replacing displayed data", async () => {
  const ctx = await loadedWishlist(); chooseCurrencies(ctx,"gb",["us"]);
  ctx.run('const connectedRequest = request; let interruptPoll = true; request = async (path, options) => { if (path.endsWith("u".repeat(32)) && interruptPoll) {interruptPoll = false; throw new Error("Disconnected");} return connectedRequest(path, options); };');
  ctx.get("update-currencies").listeners.click(); await settle();
  assert.equal(ctx.run("resultHome"),"pl");
  assert.equal(ctx.run("comparisonCoordinator.busy"),true);
  assert.match(ctx.get("notice").textContent,/Reconnecting/);
  ctx.snapshots.push(switchedWishlist()); await ctx.run("pollWishlistCurrencies()");
  assert.equal(ctx.run("resultHome"),"gb");
  assert.equal(ctx.run("comparisonCoordinator.busy"),false);
});

test("currency switches retain both offer sets and reuse the newly completed source on the next switch", async () => {
  const original = offerFixture();
  const ctx = await loadedWishlist(wishlistSnapshot("complete",{items:[original]}));
  ctx.get("show-best-offers").checked = true; ctx.get("show-best-offers").listeners.change();
  const changed = offerFixture(); changed.best_offers.pl.name = "Updated edition";
  changed.best_offers.gb = {...changed.best_offers.us, price:{...changed.best_offers.us.price,region:"gb",currency:"GBP"}};
  delete changed.best_offers.us;
  for (const comparison of [changed.comparison,changed.best_offer_comparison]) {
    comparison.alternatives[0].region = "gb"; comparison.alternatives[0].currency = "GBP";
  }
  chooseCurrencies(ctx,"pl",["gb"]);
  ctx.snapshots.push(wishlistSnapshot("running",{items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  assert.match(contentText(ctx.get("rows").children[0]),/Complete Edition/);
  ctx.snapshots.push(wishlistSnapshot("complete",{items:[changed]})); await ctx.run("pollWishlistCurrencies()");
  assert.equal(ctx.get("show-best-offers").checked,true);
  assert.match(contentText(ctx.get("rows").children[0]),/Updated edition/);
  const csv = parseCsv(ctx.run("buildCsv(false)"));
  assert.equal(csv.rows[0].best_offer_name,"Updated edition");
  assert.equal(csv.rows[1].storefront,"gb");
  chooseCurrencies(ctx,"pl",["us"]); ctx.snapshots.push(wishlistSnapshot("complete",{items:[original]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  const submission = ctx.calls.filter(c => c.path.endsWith("/currencies")).at(-1);
  assert.equal(submission.path,`/api/jobs/${"u".repeat(32)}/currencies`);
  assert.equal(submission.authorization,"Bearer " + "v".repeat(43));
  assert.equal(ctx.calls.filter(c => c.path === "/api/jobs").length,1);
});

test("both currency pickers show decorative local flags while retaining storefront text and native controls", () => {
  const ctx = setup();
  for (const [target, type] of [["baseline-options", "radio"], ["comparison-options", "checkbox"]]) {
    const cards = ctx.get(target).children;
    assert.equal(cards.length, Object.keys(storefrontRegistry).length);
    for (const card of cards) {
      const region = card.dataset.storefront, value = storefrontRegistry[region];
      const [input, caption, flag] = card.children;
      assert.equal(input.type, type);
      assert.equal(input.value, region);
      assert.equal(caption.textContent, value.currency);
      assert.ok(caption.children[0].textContent.includes(value.currency_name));
      assert.ok(caption.children[0].textContent.includes(value.name));
      assert.equal(flag.tagName, "svg");
      assert.equal(flag.namespaceURI, "http://www.w3.org/2000/svg");
      assert.equal(flag.children[0].attributes.href, `/flags.svg#${value.currency === "EUR" ? "eu" : region}`);
      assert.equal(flag.attributes["aria-hidden"], "true");
      assert.equal(flag.attributes.focusable, "false");
      assert.equal(flag.attributes.width, "24"); assert.equal(flag.attributes.height, "24");
    }
  }
  assert.equal(ctx.get("baseline-options").children.find(card => card.dataset.storefront === "pl").children[0].checked, true);
  assert.deepEqual(ctx.get("comparison-options").children.filter(card => card.children[0].checked).map(card => card.dataset.storefront), ["us", "de"]);
});

test("the full picker selects all 36 alternatives, searches without deselecting, and clears explicitly", () => {
  const ctx = fullSetup();
  assert.equal(ctx.get("baseline-options").children.length,37);
  assert.equal(ctx.get("comparison-options").children.length,37);
  ctx.get("select-all-currencies").listeners.click();
  assert.equal(ctx.regions.filter(el=>el.checked).length,36);
  assert.equal(ctx.regions.find(el=>el.value==="pl").checked,false);
  assert.match(ctx.get("selection-help").textContent,/36 of 36/);
  ctx.get("currency-search").value = "Japan"; ctx.get("currency-search").listeners.input();
  assert.deepEqual(ctx.get("baseline-options").children.filter(el=>!el.hidden).map(el=>el.dataset.storefront),["jp"]);
  assert.deepEqual(ctx.get("comparison-options").children.filter(el=>!el.hidden).map(el=>el.dataset.storefront),["jp"]);
  assert.equal(ctx.regions.filter(el=>el.checked).length,36);
  ctx.get("clear-currencies").listeners.click();
  assert.equal(ctx.regions.some(el=>el.checked),false);
  ctx.get("currency-search").value = ""; ctx.get("currency-search").listeners.input();
  assert.equal(ctx.get("comparison-options").children.filter(el=>!el.hidden).length,36);
});

test("many-currency restoration preserves order, hidden conflicts and the full selection limit", () => {
  const ctx = fullSetup(), regions = allAlternatives("jp").reverse();
  assert.equal(ctx.run(`restoreRequest({request:{identifier:"example",home:"jp",regions:${JSON.stringify(regions)}}})`),true);
  assert.deepEqual(Array.from(ctx.run("lastRequest.regions")),regions);
  assert.equal(ctx.regions.filter(el=>el.checked).length,36);
  assert.equal(ctx.run(`validCurrencies(${JSON.stringify({home:"jp",regions:[...regions,regions[0]]})})`),false);
  assert.equal(ctx.run(`restoreRequest({request:{identifier:"example",home:"jp",regions:${JSON.stringify([...regions,"jp"])}}})`),false);
  chooseCurrencies(ctx,"us",["jp","de","gb","no"]);
  assert.equal(ctx.regions.filter(el=>el.checked).length,4);
  ctx.run("setBusy(true)");
  assert.equal(ctx.get("select-all-currencies").disabled,true);
  assert.equal(ctx.get("clear-currencies").disabled,true);
});

test("all-currency wishlist updates preserve the old matrix and restore pending credentials on reload", async () => {
  const ctx = fullSetup(); ctx.get("wishlist-order").value = "priority";
  ctx.snapshots.push(wishlistSnapshot()); ctx.ready(); await settle();
  chooseCurrencies(ctx,"jp",allAlternatives("jp"));
  ctx.snapshots.push(wishlistSnapshot("running",{home:"jp",items:[]}));
  ctx.get("update-currencies").listeners.click(); await settle();
  assert.equal(ctx.get("wishlist-storefront-headings").children.length,2);
  assert.equal(ctx.get("wishlist-table").style.getPropertyValue("--region-count"),"2");
  const restored = fullSetup(Object.fromEntries(ctx.storage),"developer",[wishlistSnapshot("running",{home:"jp",items:[]})]); await settle();
  assert.equal(restored.run("resultHome"),"pl");
  assert.equal(restored.regions.filter(el=>el.checked).length,36);
  assert.equal(restored.run("comparisonCoordinator.busy"),true);
  restored.snapshots.push(wishlistSnapshot("complete",{home:"jp",items:[manyCurrencyGame("jp")]}));
  await restored.run("pollWishlistCurrencies()");
  assert.equal(restored.run("resultHome"),"jp");
  assert.equal(restored.get("wishlist-storefront-headings").children.length,36);
  assert.equal(restored.get("wishlist-table").style.getPropertyValue("--region-count"),"36");
  const csv = parseCsv(restored.run("buildCsv(false)"));
  assert.equal(csv.rows.length,37);
  assert.equal(new Set(csv.rows.map(row=>row.baseline_currency)).size,1);
  assert.equal(csv.rows[0].baseline_currency,"JPY");
});

test("applying valid setup choices before loading results keeps them without a request", () => {
  const ctx = creatorSetup();
  const calls = ctx.calls.length;
  chooseCurrencies(ctx, "gb", ["no"]);
  const update = ctx.get("update-currencies");
  assert.equal(update.disabled, false);
  update.listeners.click();
  assert.equal(ctx.get("currency-panel-body").hidden, true);
  assert.equal(ctx.run("currencySelection().home"), "gb");
  assert.equal(ctx.calls.length, calls);
});
