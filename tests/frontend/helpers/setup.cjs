const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { Element } = require("./dom.cjs");
const { game, wishlistSnapshot } = require("./fixtures.cjs");

const pageHtml = fs.readFileSync("web/index.html", "utf8");

function setup(selectors = {}, extras = {}, ownedLibraryEnabled = false) {
  const elements = new Map(), documentEvents = new Map();
  const get = id => { if(!elements.has(id)) { const el = new Element("div"); el.id = id; elements.set(id, el); } return elements.get(id); };
  function addEventListener(name, callback) {
    const previous = documentEvents.get(name);
    documentEvents.set(name, previous ? event => { previous(event); callback(event); } : callback);
  }
  const context = vm.createContext({Intl, Event, console, queueMicrotask, setTimeout, clearTimeout, document: {addEventListener,documentElement:{dataset:{ownedLibraryEnabled:String(ownedLibraryEnabled),storefronts:fs.readFileSync("steam_price_polisher/storefronts.json","utf8")}},getElementById: get, createElement: tag => new Element(tag), querySelectorAll: query => selectors[query] || []}, sessionStorage: {getItem: () => null}, window: {}, ...extras});
  context.document.createElementNS = (namespace, tag) => { const element = new Element(tag); element.namespaceURI = namespace; return element; };
  if (context.window.matchMedia) {
    for (const prefix of ["wishlist", "library"]) {
      new Element("div").append(get(prefix + "-scrollbar"));
    }
  }
  vm.runInContext(fs.readFileSync("web/money.js", "utf8"), context);
  vm.runInContext(fs.readFileSync("web/welcome.js", "utf8"), context);
  vm.runInContext(fs.readFileSync("web/app.js", "utf8"), context);
  return {get, dispatchDocument: (name, event) => documentEvents.get(name)?.(event), ready: () => { const callback = documentEvents.get("DOMContentLoaded"); documentEvents.delete("DOMContentLoaded"); callback?.(); }, run: source => vm.runInContext(source, context)};
}

const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(setImmediate); };

function creatorSetup(savedValues = {}, kind = "developer", loadLibrary = false, initialSnapshots = [], ownedLibraryEnabled = loadLibrary, registryWait = null, allStorefronts = false) {
  const examples = [{app_id:"1",name:"First"},{app_id:"2",name:"Second"},{app_id:"3",name:"Third"}];
  const registry = [{id:"studio",name:"Studio",selector:{kind,name:"Studio"},role:kind,homepage:"https://store.steampowered.com/developer/studio/",icon:"https://avatars.fastly.steamstatic.com/icon.jpg",examples}];
  const storage = new Map(Object.entries(savedValues)), calls = [], snapshots = [...initialSnapshots], searches = [], submissions = [], timers = new Map(), timerDelays = new Map();
  let timerId = 0;
  const radios = Object.keys(allStorefronts ? JSON.parse(fs.readFileSync("steam_price_polisher/storefronts.json","utf8")) : {pl:1,us:1,de:1,no:1,gb:1}).map(value => { const el = new Element("input"); el.value = value; el.name = "home"; el.checked = value === "pl"; return el; });
  const regions = radios.map(radio => { const el = new Element("input"); el.value = radio.value; el.name = "region"; el.checked = ["us","de"].includes(el.value); const label = new Element("label"); el.closest = () => label; return el; });
  const selectors = {'[name="home"]':radios,'[name="region"]':regions,'[name="region"]:checked':regions.filter(el => el.checked)};
  const libraryFilters = ["all","fair","expensive","discounts","skipped"].map(value => { const el = new Element("button"); el.dataset.filter = value; return el; });
  const librarySorts = ["name","home","difference","percentage"].map(value => { const el = new Element("button"); el.dataset.sort = value; const th = new Element("th"); el.closest = () => th; return el; });
  selectors[".library-filter"] = libraryFilters; selectors[".library-sort"] = librarySorts;
  const testContext = setup(selectors, {
    sessionStorage:{getItem:key => storage.get(key) || null,setItem:(key,value) => storage.set(key,value)},
    setTimeout:(callback, delay) => { timers.set(++timerId, callback); timerDelays.set(timerId, delay); return timerId; }, clearTimeout:id => { timers.delete(id); timerDelays.delete(id); },
    fetch:async (path, options = {}) => {
      calls.push({path,body:options.body ? JSON.parse(options.body) : null, authorization:options.headers?.Authorization});
      let data;
      if (path === "/welcome.json") data = JSON.parse(fs.readFileSync("web/welcome.json", "utf8"));
      else if (path === "/api/creators") {
        if (registryWait) await registryWait;
        data = {developers:registry.map(c => ({...c,selector:{kind:"developer",name:c.name}})),
          publishers:registry.map(c => ({...c,selector:{kind:"publisher",name:c.name}}))};
      }
      else if (path === "/api/creators/search") {
        data = searches.shift() || {creators: [], exact_matches: []};
        if (data.error) return {ok:false, json:async () => data};
      }
      else if (path === "/api/jobs" || path === "/api/creator-jobs" || path === "/api/library-jobs" || path.endsWith("/currencies")) data = submissions.shift() || {id:(path.endsWith("/currencies") ? "u" : "a").repeat(32),token:(path.endsWith("/currencies") ? "v" : "b").repeat(43)};
      else if (path.endsWith("/cancel")) data = {state:"cancelling"};
      else if (path.endsWith("/remove")) data = {removed:JSON.parse(options.body).app_ids};
      else data = snapshots.shift() || {state:"complete",message:"Checked 3 games.",catalogs:{},items:examples.map(item => game(item.app_id,item.name)),rates:[],warnings:[]};
      return {ok:!data.httpStatus,status:data.httpStatus || 200,json:async () => data};
    }
  }, ownedLibraryEnabled);
  selectors['[data-storefront]'] = [...testContext.get("baseline-options").children,...testContext.get("comparison-options").children];
  if (loadLibrary) {
    testContext.get("library-wishlist-order").value = "name";
    testContext.run(fs.readFileSync("web/library.js", "utf8"));
  }
  testContext.run(fs.readFileSync("web/creators.js", "utf8"));
  const get = id => testContext.get(id.replace(/^creators-/, kind + "s-").replace(/^creator-/, kind + "-"));
  const group = () => get("creator-groups").children[0];
  const body = () => group().children[1].children[0].children[0].children[2];
  return {...testContext,get,calls,storage,snapshots,searches,submissions,radios,regions,timers,timerDelays,group,body,libraryFilters,librarySorts};
}

function removalWishlist(count = 3) {
  const ctx = creatorSetup();
  const data = Array.from({length:count}, (_, index) => game(String(index + 1), `Title ${index + 1}`));
  ctx.run(`job = {id:"a".repeat(32), token:"b".repeat(43)};
    lastRequest = {identifier:"example",home:"pl",regions:["us"],order:"priority"};
    displayedWishlist = {request:lastRequest,data:{items:${JSON.stringify(data)},rates:[],state:"complete",total:${count}}};
    applyWishlistSnapshot(displayedWishlist.data,lastRequest);`);
  return ctx;
}
function expireRemoval(ctx, owner, id) {
  const timer = ctx.run(`removalNotices.find("${owner}", "${id}").timer`);
  const callback = ctx.timers.get(timer); ctx.timers.delete(timer); callback();
}

function fireCatalogTimer(ctx, delay) {
  const entry = [...ctx.timerDelays].find(([id, value]) => value === delay && ctx.timers.has(id));
  assert.ok(entry, `Expected a ${delay}ms timer`);
  const callback = ctx.timers.get(entry[0]); ctx.timers.delete(entry[0]); ctx.timerDelays.delete(entry[0]);
  return callback();
}

function chooseCurrencies(ctx, home, regions) {
  if (ctx.get("currency-panel-body").hidden) ctx.get("currency-panel-toggle").listeners.click();
  ctx.radios.forEach(el => el.checked = el.value === home);
  ctx.regions.forEach(el => el.checked = regions.includes(el.value));
  ctx.run("preferredComparisons = null; updateSelections();");
}
async function loadedWishlist(snapshot = wishlistSnapshot()) {
  const ctx = creatorSetup(); ctx.get("wishlist-order").value = "priority";
  ctx.snapshots.push(snapshot);
  await ctx.run('start({identifier:"example",...currencySelection(),order:"priority"})');
  await settle(); return ctx;
}

const fullSetup = (storage = {}, kind = "developer", snapshots = []) => creatorSetup(storage,kind,false,snapshots,false,null,true);

module.exports = {
  pageHtml, setup, settle, creatorSetup, removalWishlist, expireRemoval,
  fireCatalogTimer, chooseCurrencies, loadedWishlist, fullSetup,
};
