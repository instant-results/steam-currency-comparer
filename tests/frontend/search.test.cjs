const assert = require("node:assert/strict");
const fs = require("node:fs");
const {test} = require("node:test");
const { game, skipped, savedCatalogPair } = require("./helpers/fixtures.cjs");
const { setup, settle, creatorSetup, fireCatalogTimer } = require("./helpers/setup.cjs");
const { Element, descendants, findCatalogRemoveButton } = require("./helpers/dom.cjs");

for (const kind of ["developer", "publisher"]) test(`${kind} name search debounces edits, submits immediately and cancels on leaving`, async () => {
  const ctx = creatorSetup({}, kind); ctx.get("creators-tab").listeners.click(); await settle();
  const query = ctx.get("creator-query"), searchCalls = () => ctx.calls.filter(call => call.path === "/api/creators/search");
  query.value = "Va"; query.listeners.input();
  const first = [...ctx.timers.keys()][0];
  query.value = "Valve"; query.listeners.input();
  assert.equal(ctx.timers.has(first), false);
  assert.equal(searchCalls().length, 0);
  fireCatalogTimer(ctx, 4000); await settle();
  assert.equal(searchCalls().length, 1);
  assert.deepEqual(searchCalls()[0].body, {query:"Valve", home:"pl", role:kind});
  query.value = "Supergiant"; query.listeners.input();
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.equal(searchCalls().length, 2);
  assert.equal([...ctx.timers.values()].length, 0);
  query.value = "x"; query.listeners.input();
  assert.equal([...ctx.timers.values()].length, 0);
  query.value = "New name"; query.listeners.input();
  ctx.get("wishlist-tab").listeners.click();
  assert.equal([...ctx.timers.values()].length, 0);
});

for (const kind of ["developer", "publisher"]) test(`${kind} ignores stale search responses and runs the latest elapsed query after an in-flight search`, async () => {
  const ctx = creatorSetup({}, kind); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.run(`const catalogFetch = fetch; window.searchCount = 0;
    fetch = (path, options) => path === '/api/creators/search'
      ? (window.searchCount++, new Promise(resolve => {window.finishCatalogSearch = resolve;})) : catalogFetch(path, options);`);
  const query = ctx.get("creator-query"); query.value = "Old query"; query.listeners.input();
  fireCatalogTimer(ctx, 4000); await settle();
  query.value = "Latest query"; query.listeners.input();
  fireCatalogTimer(ctx, 4000); await settle();
  assert.equal(ctx.run("window.searchCount"), 1);
  ctx.run(`window.finishCatalogSearch({ok:true,json:async()=>({exact_matches:[{id:'${kind}-'+'a'.repeat(24),name:'Old query',selector:{kind:'${kind}',name:'Old query'}}]})})`);
  await settle();
  assert.equal(ctx.run("window.searchCount"), 2);
  assert.equal(ctx.get("creator-search-results").children.length, 0);
  ctx.run("window.finishCatalogSearch({ok:true,json:async()=>({exact_matches:[]})})"); await settle();
  assert.match(ctx.get("creator-search-status").textContent, /No matching/);
});

for (const kind of ["developer", "publisher"]) test(`${kind} search shows Add before its accessible organization name`, async () => {
  const ctx = creatorSetup({}, kind); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("creator-query").value = "Studio Name";
  ctx.searches.push({exact_matches:[{id:kind+'-'+'d'.repeat(24),name:"Studio Name",selector:{kind,name:"Studio Name"}}]});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  const row = ctx.get("creator-search-results").children[0], button = row.children[0].children[0];
  assert.equal(row.tagName, "li");
  assert.equal(ctx.get("creator-search-status").textContent, `Choose a ${kind} to add to the current comparison.`);
  assert.equal(button.textContent, "+ Add");
  assert.equal(row.children[1].children[0].textContent, "Studio Name");
  assert.match(button.attributes["aria-label"], /Add Studio Name/);
});

for (const kind of ["developer", "publisher"]) test(`${kind} search-results block follows its tab and clears stale matches on edits`, async () => {
  const ctx = creatorSetup({}, kind); ctx.get("creators-tab").listeners.click(); await settle();
  const other = kind === "developer" ? "publisher" : "developer";
  assert.equal(ctx.get("creator-search-discovery").hidden, false);
  assert.equal(ctx.get(other+"-search-discovery").hidden, true);
  const name = "Studio & <Partners>";
  ctx.get("creator-query").value = name;
  ctx.searches.push({exact_matches:[{id:kind+'-'+'c'.repeat(24),name,selector:{kind,name}}]});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.equal(ctx.get("creator-search-results").children[0].children[1].children[0].textContent, name);
  ctx.get(other+"s-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creator-search-discovery").hidden, true);
  assert.equal(ctx.get(other+"-search-discovery").hidden, false);
  assert.equal(ctx.get(other+"-search-results").children.length, 0);
  ctx.get(kind+"s-tab").listeners.click(); await settle();
  assert.equal(ctx.get("creator-search-discovery").hidden, false);
  assert.equal(ctx.get("creator-search-results").children.length, 1);
  ctx.get("creator-query").value = ""; ctx.get("creator-query").listeners.input();
  assert.equal(ctx.get("creator-search-results").children.length, 0);
  assert.equal(ctx.get("creator-search-status").textContent, "");
  ctx.get("wishlist-tab").listeners.click();
  assert.equal(ctx.get("creator-search-discovery").hidden, true);
  assert.equal(ctx.get(other+"-search-discovery").hidden, true);
});

test("a catalog query typed during registry initialization still runs automatically", async () => {
  let ready;
  const registry = new Promise(resolve => {ready = resolve;});
  const ctx = creatorSetup({}, "developer", false, [], false, registry);
  ctx.get("creators-tab").listeners.click();
  ctx.get("creator-query").value = "Valve"; ctx.get("creator-query").listeners.input();
  fireCatalogTimer(ctx,4000); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/api/creators/search").length,0);
  ready(); await settle(); fireCatalogTimer(ctx,4000); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/api/creators/search").length,1);
});

for (const kind of ["developer", "publisher"]) test(`${kind} navigation targets the selected catalog even when shared titles are filtered out`, async () => {
  const saved = savedCatalogPair(kind);
  const ctx = creatorSetup({[`polisher-${kind}-job`]:JSON.stringify(saved)}, kind);
  ctx.get("creators-tab").listeners.click(); await settle();
  ctx.searches.push({exact_matches:[{id:"studio"}, saved.creators[0]]});
  ctx.get("creator-query").value = "studio";
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  const views = descendants(ctx.get("creator-search-results")).filter(el => el.classList.contains("view-game"));
  assert.equal(views.length, 2);
  assert.match(views[1].attributes["aria-label"], /View in comparison: Other studio/);
  const groups = ctx.get("creator-groups").children;
  const [first, second] = groups;
  const titles = groups.map(group => descendants(group).find(el => el.tagName === "h3"));
  const head = ctx.get("creator-columns-head");
  const search = descendants(head).find(el => el.type === "search");
  search.value = "Exclusive"; search.listeners.input();
  assert.ok(!descendants(second).some(el => el.dataset.appId));
  const shell = new Element("div");
  shell.append(ctx.get("creators-scrollbar"));
  shell.offsetHeight = 16;
  head.children[1].offsetHeight = 72;
  const visits = [];
  for (const group of groups) group.scrollIntoView = options => {
    assert.equal(options.behavior, "instant");
    visits.push(group);
  };
  const requests = ctx.calls.length;
  views[0].listeners.click();
  views[1].listeners.click();
  assert.equal(visits[0], first);
  assert.equal(visits[1], second);
  assert.equal(second.style.scrollMarginTop, "88px");
  assert.equal(titles[1].focused, true);
  assert.equal(titles[0].classList.contains("located-catalog"), false);
  assert.equal(titles[1].classList.contains("located-catalog"), true);
  fireCatalogTimer(ctx, 1800);
  assert.equal(titles[1].classList.contains("located-catalog"), false);
  assert.equal(search.value, "Exclusive");
  assert.equal(ctx.calls.length, requests);
  findCatalogRemoveButton(second).listeners.click({detail:1});
  assert.equal(views[1].hidden, true);
  views[1].listeners.click();
  assert.equal(visits.length, 2);
  ctx.get("removal-notices").children[0].children[1].listeners.click();
  assert.equal(views[1].hidden, false);
  views[1].listeners.click();
  assert.equal(visits[2], second);
});

test("developer search adds a dynamic catalog while retaining featured rows and restores its catalog", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  const retained = ctx.body().children[0];
  const creator = {id:"developer-"+"d".repeat(24),name:"ConcernedApe",selector:{kind:"developer",name:"ConcernedApe"}};
  ctx.searches.push({creators:[],exact_matches:[creator]});
  ctx.get("creator-query").value = "ConcernedApe";
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  const match = ctx.get("creator-search-results").children[0];
  const button = match.children[0].children[0], view = match.querySelector(".view-game");
  assert.equal(view.hidden, true);
  ctx.snapshots.push({state:"complete",message:"Done",catalogs:{[creator.id]:{
    products:[{app_id:"4",name:"Stardew Valley"}],next_start:12,has_more:true,total:15}},
    items:[game("4","Stardew Valley")],rates:[],warnings:[]});
  button.listeners.click();
  assert.equal(view.hidden, true);
  await settle();
  assert.equal(view.hidden, false);
  assert.equal(ctx.get("creator-groups").children.length,2);
  assert.equal(ctx.body().children[0],retained);
  assert.equal(button.textContent,"✓ Added");
  assert.equal(button.disabled,true);
  const submitted = ctx.calls.filter(c => c.path === "/api/creator-jobs").at(-1).body;
  assert.deepEqual(submitted.selector,creator.selector);
  assert.equal(submitted.creator_id,creator.id);
  const restored = creatorSetup({"polisher-developer-job":ctx.storage.get("polisher-developer-job")});
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-groups").children.length,2);
  const dynamic = restored.get("creator-groups").children[1];
  assert.equal(dynamic.children[1].children[0].children[0].children[2].children.length,1);
  dynamic.children[1].children[1].children[1].listeners.click(); await settle();
  assert.equal(restored.calls.filter(c => c.path === "/api/creator-jobs").at(-1).body.start,12);
});

test("creator search distinguishes empty matches, failures, and exact-name roles", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("creator-query").value = "A & B";
  ctx.searches.push({creators:[],exact_matches:[{id:"developer-"+"a".repeat(24),name:"A & B",selector:{kind:"developer",name:"A & B"}}]});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.match(ctx.get("creator-search-status").textContent,/Choose a developer/);
  assert.equal(ctx.get("creator-search-results").children[0].children[1].children[0].textContent,"A & B");
  ctx.run("setBusy(true); window.creatorPane.refreshControls();");
  assert.equal(ctx.get("creator-search-results").children[0].children[0].children[0].disabled,true);
  ctx.run("setBusy(false);");
  ctx.searches.push({error:"Steam is unavailable"});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.equal(ctx.get("creator-search-status").textContent,"Steam is unavailable");
  assert.equal(ctx.get("creator-search-results").children.length,0);
  assert.equal(ctx.get("creator-search-submit").disabled,false);
  ctx.searches.push({creators:[],exact_matches:[]});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.match(ctx.get("creator-search-status").textContent,/No matching developers/);
});

test("developer search ignores homepage and publisher options and deduplicates names", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  const developer = {id:"developer-"+"a".repeat(24),name:"Valve",selector:{kind:"developer",name:"Valve"}};
  const publisher = {id:"publisher-"+"b".repeat(24),name:"Valve",selector:{kind:"publisher",name:"Valve"}};
  ctx.searches.push({creators:[{id:"steam-123",name:"Valve",selector:{kind:"homepage",clan_id:"123"}}],exact_matches:[developer,developer,publisher]});
  ctx.get("creator-query").value = "Valve";
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  const rows = ctx.get("creator-search-results").children;
  assert.equal(rows.length,1);
  assert.equal(rows[0].children[1].children[0].textContent,"Valve");
  const buttons = rows[0].children[0].children;
  assert.deepEqual(buttons.map(button => button.textContent),["+ Add"]);
  buttons[0].listeners.click(); await settle();
  assert.deepEqual(ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body.selector,developer.selector);
  assert.equal(buttons[0].disabled,true);
});

function additionsSetup(options = {}) {
  const calls = [], saved = new Map(Object.entries(options.saved || {})), timers = [], delays = [];
  const ctx = setup(options.selectors, {URL, sessionStorage: {getItem: key => saved.get(key) || null,
    setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key)},
    setTimeout: (callback, delay) => { timers.push(callback); delays.push(delay); return timers.length; }, clearTimeout: id => { if (id) timers[id - 1] = null; },
    fetch: async (url, init) => {
      calls.push({url, body: init?.body ? JSON.parse(init.body) : null});
      if (options.fetch) return options.fetch(url, init);
      return {ok:true,json:async()=>({id:'a'.repeat(32),token:'b'.repeat(43)})};
    }});
  ctx.run(`lastRequest = {identifier:'76561198000000000',home:'pl',regions:['us'],order:'priority'};
    items = [${JSON.stringify(game('20','Existing game'))}];
    displayedWishlist = {request:lastRequest,data:{state:'complete',items,rates:[],total:1}};`);
  ctx.run(fs.readFileSync('web/games.js','utf8'));
  return {...ctx, calls, saved, timers, delays};
}
const settleAdditions = () => new Promise(resolve => setImmediate(resolve));

test('name search waits four seconds after the last edit; IDs and profiles require submission', async () => {
  const ctx=additionsSetup({fetch:async()=>({ok:true,json:async()=>({games:[]})})});
  ctx.get('identifier').value='Ha'; ctx.get('identifier').listeners.input();
  const first=ctx.timers.length-1;
  assert.equal(ctx.delays[first],4000);
  assert.equal(ctx.calls.length,0);
  ctx.get('identifier').value='Hades'; ctx.get('identifier').listeners.input();
  assert.equal(ctx.timers[first],null);
  ctx.timers.at(-1)(); await settleAdditions();
  assert.deepEqual(ctx.calls.map(call=>call.body.query),['Hades']);
  for(const input of ['','H','1145360','https://store.steampowered.com/app/1145360/','76561198000000000']) {
    const before=ctx.timers.length;
    ctx.get('identifier').value=input; ctx.get('identifier').listeners.input();
    assert.equal(ctx.timers.length,before);
  }
  assert.equal(ctx.calls.length,1);
});

test('manual search cancels the automatic timer', async () => {
  const ctx=additionsSetup({fetch:async()=>({ok:true,json:async()=>({games:[]})})});
  ctx.get('identifier').value='Hades'; ctx.get('identifier').listeners.input();
  const pending=ctx.timers.length-1;
  await ctx.run('window.gameAdditions.submit()');
  assert.equal(ctx.timers[pending],null);
  assert.equal(ctx.calls.length,1);
});

test('a newer automatic search waits for the old request and discards stale matches', async () => {
  let finish;
  const ctx=additionsSetup({fetch:async()=>({ok:true,json:()=>new Promise(resolve=>finish=resolve)})});
  ctx.get('identifier').value='Hades'; ctx.get('identifier').listeners.input();
  ctx.timers.at(-1)(); await settleAdditions();
  ctx.get('identifier').value='Hollow Knight'; ctx.get('identifier').listeners.input();
  ctx.timers.at(-1)(); await settleAdditions();
  assert.equal(ctx.calls.length,1);
  finish({games:[{app_id:'10',name:'Stale result',kind:'Game'}]}); await settleAdditions();
  assert.equal(ctx.get('game-matches').children.length,0);
  assert.deepEqual(ctx.calls.map(call=>call.body.query),['Hades','Hollow Knight']);
  finish({games:[]}); await settleAdditions();
});

test('shared input distinguishes profiles, game URLs, IDs and names without confusing bundle links', () => {
  const ctx=additionsSetup();
  for(const [input,kind] of [['76561198000000000','profile'],['https://steamcommunity.com/id/example','profile'],
    ['1145360','game'],['https://store.steampowered.com/app/1145360/Hades/?snr=x','game'],['Hades','search'],
    ['https://store.steampowered.com/bundle/12/','invalid'],['https://evil.test/app/1145360/','invalid'],['4294967296','invalid']]) {
    assert.equal(ctx.run(`window.gameAdditions.inputKind(${JSON.stringify(input)}).kind`),kind);
  }
});

test('first addition submits immediately and later additions only batch while existing work is busy', async () => {
  let finish;
  const ctx=additionsSetup({fetch:async (url) => url==='/api/jobs'
    ? {ok:true,json:async()=>({id:'a'.repeat(32),token:'b'.repeat(43)})}
    : {ok:true,json:()=>new Promise(resolve=>finish=resolve)}});
  ctx.run('window.gameAdditions.add("10", "First addition")');
  assert.equal(ctx.calls.length,1); // No timeout/debounce before the POST.
  assert.deepEqual(ctx.calls[0].body.app_ids,['20','10']);
  ctx.run('window.gameAdditions.add("11"); window.gameAdditions.add("12"); window.gameAdditions.add("11")');
  await settleAdditions();
  assert.equal(ctx.calls.filter(call=>call.url==='/api/jobs').length,1);
  finish({state:'complete',message:'Complete',items:[game('20','Existing'),{...game('10','New'),manually_added:true}],rates:[],total:2});
  await settleAdditions();
  const posts=ctx.calls.filter(call=>call.url==='/api/jobs');
  assert.equal(posts.length,2);
  assert.deepEqual(posts[1].body.app_ids,['20','10','11','12']);
  assert.deepEqual(posts[1].body.added_app_ids,['10','11','12']);
});

test('additions use displayed currencies and preserve the old snapshot after a failed submission', async () => {
  const ctx=additionsSetup({fetch:async()=>({ok:false,status:429,json:async()=>({error:'Service busy'})})});
  ctx.run('window.gameAdditions.add("10")');
  await settleAdditions();
  assert.deepEqual(ctx.calls[0].body.regions,['us']);
  assert.equal(ctx.run('items[0].app_id'),'20');
  assert.equal(ctx.get('games-retry').hidden,false);
  assert.match(ctx.get('games-status').textContent,/Service busy/);
  assert.equal(JSON.parse(ctx.saved.get('polisher-game-additions')).queued[0][0],'10');
});

test('search does not start a comparison until a match is selected and renders names as text', async () => {
  const ctx=additionsSetup({fetch:async(url)=>({ok:true,json:async()=>url==='/api/games/search'
    ? {games:[{app_id:'10',name:'<b>Game</b>',kind:'Game'}]}
    : {id:'a'.repeat(32),token:'b'.repeat(43)}})});
  ctx.get('identifier').value='Game';
  await ctx.run('window.gameAdditions.submit()');
  assert.equal(ctx.calls.length,1);
  assert.equal(ctx.calls[0].url,'/api/games/search');
  assert.match(ctx.get('game-matches').children[0].children[1].textContent,/<b>Game<\/b>/);
  assert.equal(ctx.get('game-matches').children[0].children[0].textContent,'+ Add');
  ctx.get('game-matches').children[0].children[0].listeners.click();
  assert.equal(ctx.calls[1].url,'/api/jobs');
});

async function searchWithQueue() {
  const games = ['20','10','11'].map(app_id => ({app_id,name:'Game '+app_id,kind:'Game'}));
  const pending = [];
  const filters = ["all", "fair", "expensive"].map((value, i) => {
    const button = new Element("button");
    button.dataset.filter = value;
    button.textContent = ["All games", "Cheaper / equal", "Pricier"][i];
    return button;
  });
  const ctx = additionsSetup({selectors:{'#wishlist-panel [data-filter]':filters}, fetch: async url => ({ok:true, json:async () => {
    if (url === '/api/games/search') return {games};
    if (url === '/api/jobs') return {id:'a'.repeat(32),token:'b'.repeat(43)};
    return new Promise(resolve => pending.push(resolve));
  }})});
  ctx.get('identifier').value = 'Game';
  await ctx.run('window.gameAdditions.submit()');
  const buttons = () => ctx.get('game-matches').children.map(row => row.firstElementChild);
  return {...ctx, buttons, async finish(state, items = []) {
    await settleAdditions();
    pending.shift()({state, items, rates:[], message:state, total:items.length});
    await settleAdditions();
  }};
}

for (const [query, category, expected] of [
  ["Existing", "fair", []],
  ["Witcher", "fair", ["Witcher"]],
  ["Existing", "expensive", ["Pricier"]],
  ["Witcher", "expensive", ["Witcher", "Pricier"]]
]) test(`View in comparison only clears confirmed conflicts for ${query} and ${category}`, async () => {
  const ctx = await searchWithQueue();
  ctx.run('window.scrollBy = options => window.move = options; window.innerHeight = 600; render()');
  const row = ctx.get("rows").firstElementChild;
  row.getBoundingClientRect = () => ({top:900, height:100});
  ctx.get("search").value = query;
  ctx.run(`sort="name"; setWishlistFilter("${category}"); render()`);
  const view = ctx.buttons()[0].parentElement.children[1].firstElementChild;
  view.listeners.click();
  if (expected.length) {
    assert.equal(ctx.get("reveal-game").open, true);
    const reasons = ctx.get("reveal-reasons").children;
    assert.equal(reasons.length, expected.length);
    expected.forEach((value,i) => assert.ok(reasons[i].textContent.includes(value)));
    ctx.get("reveal-cancel").listeners.click();
    assert.equal(ctx.run("window.move"), undefined);
    assert.equal(ctx.run("filter"), category);
    assert.equal(ctx.get("search").value, query);
    view.listeners.click();
    ctx.get("reveal-confirm").listeners.click();
  }
  assert.equal(ctx.run("filter"), category === "fair" ? "fair" : "all");
  assert.equal(ctx.get("search").value, query === "Existing" ? query : "");
  assert.equal(ctx.run("sort"), "name");
  assert.equal(ctx.get("rows").firstElementChild, row);
  assert.equal(row.focused, true);
  assert.equal(row.classList.contains("located-game"), true);
  assert.equal(ctx.run("window.move.top"), 650);
  assert.equal(ctx.run("window.move.behavior"), "instant");
});

test("a stale reveal confirmation cannot clear a new search or navigate to a removed game", async () => {
  const ctx = await searchWithQueue();
  ctx.get("search").value = "Witcher";
  ctx.run("render()");
  const view = ctx.buttons()[0].parentElement.children[1].firstElementChild;
  view.listeners.click();
  ctx.get("search").value = "Hades";
  ctx.get("reveal-confirm").listeners.click();
  assert.match(ctx.get("reveal-reasons").firstElementChild.textContent, /Hades/);
  ctx.run('removeWishlistTitle("20")');
  ctx.get("reveal-confirm").listeners.click();
  assert.equal(ctx.get("reveal-game").open, false);
  assert.equal(ctx.get("search").value, "Hades");
  assert.equal(view.hidden, true);
  assert.equal(ctx.buttons()[0].textContent, "+ Add");
});

test('Steam matches retain their position through compaction and expand on interaction', async () => {
  const ctx = await searchWithQueue();
  const list = ctx.get("game-matches"), input = ctx.get("identifier");
  assert.equal(ctx.get("games-status").textContent, "3 matching games");
  list.scrollTop = 90;
  ctx.get("currency-panel-toggle").listeners.click();
  assert.equal(list.dataset.compact, "true");
  assert.equal(list.scrollTop, 90);
  list.listeners.scroll();
  assert.equal(list.dataset.compact, "false");
  input.listeners.keydown({key:"Escape"});
  assert.equal(list.dataset.compact, "true");
  input.listeners.focus();
  assert.equal(list.dataset.compact, "false");
  assert.equal(list.scrollTop, 90);
  assert.equal(ctx.calls.length, 1);
  ctx.run("window.gameAdditions.compactMatches()");
  ctx.buttons()[1].listeners.click();
  assert.equal(list.dataset.compact, "false");
  assert.equal(ctx.buttons()[1].dataset.state, "adding");
  ctx.get("clear-game-search").listeners.click();
  assert.equal(input.value, "");
  assert.equal(list.children.length, 0);
  assert.equal(list.scrollTop, 0);
  assert.equal(ctx.get("clear-game-search").hidden, true);
  assert.equal(ctx.get("games-pending").children.length, 1);
});

test('clear search invalidates an in-flight game lookup', async () => {
  let finish;
  const ctx = additionsSetup({fetch:async () => ({ok:true, json:() => new Promise(resolve => finish=resolve)})});
  ctx.get("identifier").value = "Portal";
  const request = ctx.run("window.gameAdditions.submit()");
  await settleAdditions();
  ctx.get("clear-game-search").listeners.click();
  finish({games:[{app_id:"620",name:"Portal 2",kind:"Game"}]});
  await request;
  assert.equal(ctx.get("game-matches").children.length, 0);
  assert.equal(ctx.get("games-status").textContent, "");
});

test('match buttons track active and queued additions, removal and Undo by App ID', async () => {
  const ctx = await searchWithQueue();
  const [existing, first, second] = ctx.buttons();
  assert.equal(existing.textContent, '✓ Added');
  assert.equal(existing.disabled, true);
  first.listeners.click();
  second.listeners.click();
  assert.equal(first.dataset.state, 'adding');
  assert.match(first.attributes['aria-label'], /Adding Game 10, App ID 10/);
  assert.equal(second.textContent, 'Queued');
  assert.ok(first.disabled && second.disabled);
  ctx.get('games-pending').children[1].children[1].listeners.click();
  assert.equal(second.disabled, false);
  assert.equal(second.textContent, '+ Add');
  await ctx.finish('complete', [game('20','Existing'),game('10','New')]);
  assert.equal(first.textContent, '✓ Added');
  ctx.run('removeWishlistTitle("10")');
  assert.equal(first.textContent, '+ Add');
  assert.equal(first.disabled, false);
  ctx.run('removalNotices.undo("wishlist","10")');
  assert.equal(first.textContent, '✓ Added');
  assert.equal(first.disabled, true);
});

test('a repeated search reflects paused additions and retry submits the whole queue once', async () => {
  const ctx = await searchWithQueue();
  ctx.buttons()[1].listeners.click();
  ctx.buttons()[2].listeners.click();
  await ctx.finish('failed');
  await ctx.run('window.gameAdditions.submit()');
  const [, first, second] = ctx.buttons();
  assert.equal(first.textContent, 'Retry all');
  assert.equal(second.textContent, 'Retry all');
  assert.equal(second.disabled, false);
  second.listeners.click();
  assert.equal(first.dataset.state, 'adding');
  assert.equal(second.dataset.state, 'adding');
  const posts = ctx.calls.filter(call => call.url === '/api/jobs');
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body.added_app_ids, ['10','11']);
  await ctx.finish('cancelled');
  ctx.get('games-pending').children[1].children[1].listeners.click();
  assert.equal(first.textContent, '↻ Retry');
  first.listeners.click();
  await ctx.finish('partial', [game('20','Existing'), skipped('10','no_regional_price')]);
  assert.equal(first.textContent, '✓ Added');
  assert.equal(second.textContent, '+ Add');
});

test('clearing a paused queue allows the next addition to start immediately', async () => {
  const ctx = await searchWithQueue();
  ctx.buttons()[1].listeners.click();
  await ctx.finish('failed');
  ctx.get('games-pending').firstElementChild.children[1].listeners.click();
  ctx.buttons()[2].listeners.click();
  assert.equal(ctx.buttons()[2].dataset.state, 'adding');
  assert.deepEqual(ctx.calls.at(-1).body.added_app_ids, ['11']);
});

test('re-adding a game clears its exclusion only when the replacement delivers it', async () => {
  const ctx = await searchWithQueue();
  ctx.run('wishlistRemovals.restore({removed:["10"]}); window.gameAdditions.add("10")');
  assert.equal(ctx.run('wishlistRemovals.has("10")'),true);
  await ctx.finish("complete", [game("20","Existing"),game("10","New")]);
  assert.equal(ctx.run('wishlistRemovals.has("10")'),false);
  assert.equal(ctx.run('items[1].name'),"New");
  const submission = ctx.calls.find(call => call.url === "/api/jobs");
  assert.deepEqual(submission.body.app_ids,['20','10']);
  assert.equal(submission.body.excluded_app_ids,undefined);
});

test('manual unavailable games follow availability filters and their CSV never implies wishlist ownership', () => {
  const ctx=additionsSetup();
  ctx.run(`items=[${JSON.stringify({...skipped('10','no_regional_price'),manually_added:true})}]; render();`);
  assert.equal(ctx.get('rows').children.length,0);
  ctx.run('availability="only"; render()');
  assert.equal(ctx.get('rows').children.length,1);
  const csv=ctx.run(`buildPriceCsv(items,'pl',[],{sourceTab:'wishlist',includeOwner:true,profile:'secret-profile',regions:['us']})`);
  assert.match(csv,/manually_added/);
  assert.doesNotMatch(csv,/secret-profile/);
});

test('reloading an active addition reconnects without submitting the selection twice', async () => {
  const request = {identifier:'example',home:'pl',regions:['us'],order:'priority',app_ids:['20','10'],added_app_ids:['10']};
  const ctx=additionsSetup({saved:{'polisher-game-additions':JSON.stringify({queued:[['10','New']],
    batch:{ids:['10'],request,job:{id:'a'.repeat(32),token:'b'.repeat(43)}},paused:false})},
    fetch:async()=>({ok:true,json:async()=>({state:'complete',message:'Done',items:[game('20','Existing'),
      {...game('10','New'),manually_added:true}],rates:[],total:2})})});
  await settleAdditions();
  assert.equal(ctx.calls.length,1);
  assert.equal(ctx.calls[0].url,'/api/jobs/'+'a'.repeat(32));
  assert.equal(ctx.run('items.length'),2);
  assert.equal(ctx.run('window.gameAdditions.busy'),false);
  assert.deepEqual(JSON.parse(ctx.saved.get('polisher-game-additions')).queued,[]);
  assert.equal(ctx.get('results-title').textContent,'Example + added games');
  assert.equal(ctx.get('row-count').textContent,'2 of 2 games');
  assert.match(ctx.get('profile-attribution').textContent,/manually added/);
});

test('cancelled additions keep the previous comparison and an explicit retry queue', async () => {
  const ctx=additionsSetup({fetch:async url=>({ok:true,json:async()=>url==='/api/jobs'
    ? {id:'a'.repeat(32),token:'b'.repeat(43)}
    : {state:'cancelled',message:'Cancelled',items:[],rates:[],total:2}})});
  ctx.run('window.gameAdditions.add("10")');
  await settleAdditions();
  assert.equal(ctx.run('items.length'),1);
  assert.equal(ctx.run('items[0].app_id'),'20');
  assert.equal(ctx.get('games-retry').hidden,false);
  const saved=JSON.parse(ctx.saved.get('polisher-game-additions'));
  assert.equal(saved.paused,true);
  assert.deepEqual(saved.queued,[['10','Steam app 10']]);
});

test('expired currency updates recreate the exact selection with manual provenance and exclusions', async () => {
  const ctx=additionsSetup({fetch:async url=>({ok:true,json:()=>url==='/api/jobs'
    ? Promise.resolve({id:'a'.repeat(32),token:'b'.repeat(43)}) : new Promise(()=>{})})});
  ctx.run(`lastRequest.app_ids=['20','10']; lastRequest.added_app_ids=['10']; wishlistExpired=true;
    wishlistRemovals.restore({removed:['20'],sources:[]});
    updateWishlistCurrencies({home:'us',regions:['pl']});`);
  await settleAdditions();
  const post=ctx.calls.find(call=>call.url==='/api/jobs');
  assert.deepEqual(post.body.app_ids,['20','10']);
  assert.deepEqual(post.body.added_app_ids,['10']);
  assert.deepEqual(post.body.excluded_app_ids,['20']);
  assert.equal(post.body.home,'us');
  assert.equal(ctx.run('items[0].app_id'),'20'); // The old snapshot remains until completion.
});

test("reloading a re-add keeps the exclusion until the resumed job delivers the game", async () => {
  const ctx = await searchWithQueue();
  ctx.run('job={id:"z".repeat(32),token:"t".repeat(43)}; wishlistRemovals.restore({removed:["10"]}); saveWishlist(); window.gameAdditions.add("10")');
  await settleAdditions();
  const restored = creatorSetup(Object.fromEntries(ctx.saved), "developer", false, [
    {state:"complete",items:[game("20","Original"),game("10","Returned")],rates:[],warnings:[],total:2}
  ]);
  assert.equal(restored.run('wishlistRemovals.has("10")'), true);
  restored.run(fs.readFileSync("web/games.js","utf8"));
  await settle();
  assert.equal(restored.run('wishlistRemovals.has("10")'), false);
  assert.equal(restored.run('items[1].name'), "Returned");
  assert.equal(restored.calls.some(c => c.path === "/api/jobs"), false);
});

test("a cancelled queued re-add stays excluded during the original comparison", async () => {
  const ctx = await searchWithQueue();
  ctx.run('wishlistRemovals.restore({removed:["10"]}); setBusy(true); window.gameAdditions.add("10")');
  ctx.get("games-pending").firstElementChild.children[1].listeners.click();
  assert.equal(ctx.run('wishlistRemovals.has("10")'), true);
  assert.equal(ctx.run('filterWishlistSnapshot({items:[{app_id:"10"}]}).items.length'), 0);
});

test("a failed re-add preserves the exclusion across retry until delivery", async () => {
  const ctx = await searchWithQueue();
  ctx.run('wishlistRemovals.restore({removed:["10"]}); window.gameAdditions.add("10")');
  await ctx.finish("failed");
  assert.equal(ctx.run('wishlistRemovals.has("10")'), true);
  ctx.get("games-retry").listeners.click();
  await ctx.finish("partial", [game("20","Existing")]);
  assert.equal(ctx.run('wishlistRemovals.has("10")'), true);
});

test("an addition cannot undo a later removal of a visible title", async () => {
  const ctx = await searchWithQueue();
  ctx.run('removeWishlistTitle("20"); window.gameAdditions.add("20"); removeWishlistTitle("20"); removalNotices.commitOwner("wishlist")');
  await ctx.finish("complete", [game("20","Existing")]);
  assert.equal(ctx.run('wishlistRemovals.has("20")'), true);
  assert.equal(ctx.run("items.length"), 0);
});


for (const kind of ["developer", "publisher"]) test(`${kind} URL resolves below the field and waits for Add`, async () => {
  const ctx = creatorSetup({}, kind); ctx.get("creators-tab").listeners.click(); await settle();
  const before = ctx.calls.filter(call => call.path === "/api/creator-jobs").length;
  const query = "https://store.steampowered.com/dev/Studio/?snr=" + "a".repeat(180);
  ctx.get("creator-query").value = query;
  const candidate = {id:kind+'-'+'d'.repeat(24),name:"Linked Studio",selector:{kind,name:"Linked Studio"}};
  ctx.searches.push({exact_matches:[candidate]});
  ctx.get("creator-query").listeners.input(); fireCatalogTimer(ctx,4000); await settle();
  const searches = ctx.calls.filter(call => call.path === "/api/creators/search");
  assert.deepEqual(searches.at(-1).body,{query,home:"pl",role:kind});
  const row = ctx.get("creator-search-results").children[0];
  assert.equal(row.children[0].children[0].textContent,"+ Add");
  assert.equal(row.children[1].children[0].textContent,"Linked Studio");
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length,before);
  row.children[0].children[0].listeners.click(); await settle();
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").length,before+1);
  assert.equal(ctx.calls.filter(call => call.path === "/api/creator-jobs").at(-1).body.selector.name,"Linked Studio");
  const saved = ctx.storage.get(`polisher-${kind}-job`);
  assert.ok(JSON.parse(saved).creators.some(creator => creator.id === candidate.id));
  const restored = creatorSetup({[`polisher-${kind}-job`]:saved},kind);
  restored.get("creators-tab").listeners.click(); await settle();
  assert.equal(restored.get("creator-groups").children.length,2);
  assert.ok(JSON.parse(restored.storage.get(`polisher-${kind}-job`)).creators.some(creator => creator.id === candidate.id));
});

for (const kind of ["developer", "publisher"]) test(`${kind} wrong-role warning can stay or switch with the pasted URL`, async () => {
  const ctx = creatorSetup({},kind); ctx.get("creators-tab").listeners.click(); await settle();
  const other = kind === "developer" ? "publisher" : "developer";
  const query = "https://store.steampowered.com/dev/OtherStudio/";
  const warning = {role:other,message:`Verified ${other} credits. Open the other tab.`};
  ctx.get("creator-query").value = query;
  ctx.searches.push({exact_matches:[],role_warning:warning});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.equal(ctx.get("organization-role-warning").open,true);
  assert.equal(ctx.get("organization-role-warning-text").textContent,warning.message);
  assert.equal(ctx.get("creator-search-results").children.length,0);
  ctx.get("organization-role-warning-close").listeners.click();
  assert.equal(ctx.get("organization-role-warning").open,false);
  assert.equal(ctx.storage.get("polisher-active-tab"),kind);
  ctx.searches.push({exact_matches:[],role_warning:warning});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  let cancelled = false;
  ctx.get("organization-role-warning").listeners.cancel({preventDefault(){cancelled=true;}});
  assert.equal(cancelled,true);
  assert.equal(ctx.get("organization-role-warning").open,false);
  assert.equal(ctx.get("creator-query").focused,true);
  ctx.searches.push({exact_matches:[],role_warning:warning});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  ctx.get("organization-role-warning-switch").listeners.click(); await settle();
  assert.equal(ctx.get("organization-role-warning").open,false);
  assert.equal(ctx.storage.get("polisher-active-tab"),other);
  assert.equal(ctx.get(other+"-query").value,query);
  assert.equal(ctx.get(other+"-query").focused,true);
});

test("catalog URL results reuse existing catalog identity and invalidated warnings never appear", async () => {
  const ctx = creatorSetup(); ctx.get("creators-tab").listeners.click(); await settle();
  ctx.get("creator-query").value = "https://store.steampowered.com/dev/studio/";
  ctx.searches.push({exact_matches:[{id:"studio",name:"Studio",selector:{kind:"developer",name:"Studio"}}]});
  await ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  assert.equal(ctx.get("creator-search-results").children[0].children[0].children[0].disabled,true);
  ctx.run(`const originalCatalogFetch = fetch; fetch = (path, options) => path === '/api/creators/search'
    ? new Promise(resolve => {window.finishUrlSearch = resolve;}) : originalCatalogFetch(path, options);`);
  const pending = ctx.get("creator-search-form").listeners.submit({preventDefault(){}});
  ctx.get("creator-query").value = "Changed"; ctx.get("creator-query").listeners.input();
  ctx.run(`window.finishUrlSearch({ok:true,json:async()=>({exact_matches:[],role_warning:{role:"publisher",message:"Old warning"}})})`);
  await pending;
  assert.notEqual(ctx.get("organization-role-warning").open,true);
  assert.equal(ctx.get("creator-search-status").textContent,"");
});
