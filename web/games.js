"use strict";

// One input for profiles and individual games. Pending additions never delay an
// idle worker; only selections already waiting are combined into the next job.
(() => {
  const storageKey = "polisher-game-additions";
  const queued = new Map();
  // Only an explicit re-add can lift a finalized exclusion. A later removal
  // of a different queued or visible game must survive batch completion.
  const readding = new Set();
  let batch = null, paused = false, searching = false, searchVersion = 0, pollTimer = null;
  let searchTimer = null, searchDue = false, activeSearch = "";
  function cancelAutoSearch() { clearTimeout(searchTimer); searchTimer = null; searchDue = false; }
  const validId = id => typeof id === "string" && /^[1-9][0-9]{0,9}$/.test(id) && Number(id) <= 4294967295;
  const credentials = value => /^[A-Za-z0-9_-]{32}$/.test(value?.id) && /^[A-Za-z0-9_-]{43}$/.test(value?.token);
  function inputKind(value) {
    const text = value.trim();
    if (!text || /^\d{17}$/.test(text) || /^https?:\/\/(steamcommunity\.com|store\.steampowered\.com\/wishlist)(\/|$)/i.test(text)) return {kind: "profile"};
    if (/^\d+$/.test(text)) return validId(String(Number(text))) ? {kind: "game", id: String(Number(text))} : {kind: "invalid"};
    if (/^https?:\/\//i.test(text)) {
      try {
        const url = new URL(text), match = /^\/app\/(\d+)(?:\/[^/]*)?\/?$/.exec(url.pathname);
        if (url.hostname === "store.steampowered.com" && !url.port && !url.username && !url.password && match && validId(String(Number(match[1])))) return {kind: "game", id: String(Number(match[1]))};
      } catch (_) {}
      return {kind: "invalid"};
    }
    return {kind: "search"};
  }
  function message(text) { $("games-status").textContent = text; }
  const matches = $("game-matches"), discovery = $("game-discovery"), input = $("identifier");
  const matchCount = {
    one: count => `${count} matching game`,
    other: count => `${count} matching games`
  };
  const plural = new Intl.PluralRules(document.documentElement.lang || "en");
  function updateFade() {
    $("game-match-window").classList.toggle("more-below",
      matches.scrollHeight - matches.clientHeight - matches.scrollTop > 1);
  }
  function measureMatches() {
    if (!matches.clientWidth || !matches.firstElementChild) return;
    const count = matches.dataset.compact === "true" ? 2 : Number(getComputedStyle(matches).getPropertyValue("--full-matches")) || 4;
    const partial = matches.children[count];
    // Measure real title wrapping and the extra link on games already added.
    const height = partial ? partial.offsetTop - matches.firstElementChild.offsetTop + partial.offsetHeight / 2 : null;
    matches.style.setProperty("--match-height", height ? height + "px" : "");
    updateFade();
  }
  function setCompact(compact, anchorBelow = false) {
    if (!matches.firstElementChild || compact === (matches.dataset.compact === "true")) return;
    const before = anchorBelow ? discovery.getBoundingClientRect?.().bottom : undefined;
    matches.dataset.compact = String(compact);
    measureMatches();
    // Compensate only for movement the browser's own scroll anchoring didn't handle.
    if (compact && before !== undefined) {
      const shift = discovery.getBoundingClientRect().bottom - before;
      if (shift) window.scrollBy({top:shift, behavior:"instant"});
    }
  }
  function resetMatches() {
    matches.replaceChildren();
    matches.dataset.compact = "false";
    matches.scrollTop = 0;
    updateFade();
  }
  const expandMatches = () => setCompact(false);
  const compactMatches = () => setCompact(true, true);
  input.addEventListener("focus", expandMatches);
  input.addEventListener("click", expandMatches);
  matches.addEventListener("scroll", () => { expandMatches(); updateFade(); });
  matches.addEventListener("wheel", event => { if (event.deltaY && !event.ctrlKey) expandMatches(); }, {passive:true});
  matches.addEventListener("touchmove", expandMatches, {passive:true});
  matches.addEventListener("focusin", event => {
    if (event.target.matches(":focus-visible") && !event.target.matches(".view-game")) expandMatches();
  });
  function escapeMatches(event) {
    if (event.key !== "Escape" || !matches.firstElementChild) return;
    input.focus({preventScroll:true});
    setCompact(true);
  }
  input.addEventListener("keydown", escapeMatches);
  matches.addEventListener("keydown", escapeMatches);
  $("clear-game-search").addEventListener("click", () => {
    input.value = "";
    input.dispatchEvent(new Event("input", {bubbles:true}));
    input.focus();
  });
  window.addEventListener?.("resize", measureMatches);
  window.addEventListener?.("scroll", () => {
    if (!matches.firstElementChild || discovery.hidden || matches.dataset.compact === "true" ||
        matches.contains(document.activeElement) || $("reveal-game").open) return;
    if (discovery.getBoundingClientRect().bottom <= 0) compactMatches();
  }, {passive:true});
  $("currency-panel-toggle").addEventListener("click", compactMatches);
  $("currency-panel-body").addEventListener("change", compactMatches);
  $("search").addEventListener("input", compactMatches);
  $("wishlist-panel").addEventListener("click", event => {
    if (event.target.closest(".filter, .row-option, .sort")) compactMatches();
  });
  $("wishlist-panel").addEventListener("change", event => {
    if (event.target.matches(".card-filter")) compactMatches();
  });
  function save() {
    try { sessionStorage.setItem(storageKey, JSON.stringify({queued: [...queued], readding: [...readding], batch, paused})); } catch (_) {}
  }
  function matchState(id) {
    if (batch?.ids.includes(id)) return "adding";
    if (queued.has(id)) {
      if (!paused) return "queued";
      return queued.size > 1 ? "retryAll" : "retry";
    }
    return items.some(item => item.app_id === id) && !wishlistRemovals.has(id) ? "added" : "add";
  }
  function refreshMatches() {
    let changed = false;
    for (const row of matches.children) {
      const button = row.firstElementChild;
      const {appId, name} = button.dataset;
      const state = matchState(appId);
      const retrying = state === "retry" || state === "retryAll";
      button.disabled = retrying ? comparisonCoordinator.busy : state !== "add";
      if (button.dataset.state === state) continue;
      changed = true;
      button.dataset.state = state;
      row.children[1].firstElementChild.hidden = state !== "added";
      button.textContent = matchLabels[state];
      button.setAttribute("aria-label", matchDescriptions[state](`${name}, App ID ${appId}`));
    }
    if (changed) measureMatches();
  }
  const reveal = $("reveal-game");
  let pendingReveal = null, highlightedRow, highlightTimer;
  function viewGame(id, approved = null) {
    const source = items.find(item => item.app_id === id);
    if (!source || matchState(id) !== "added") {
      if (reveal.open) reveal.close();
      refreshMatches();
      message("This game is no longer in the comparison.");
      return;
    }
    const item = displayItem(source, resultHome, comparisonRegions(lastRequest?.regions, items));
    const search = $("search").value.trim();
    const query = matchesWishlistSearch(item, search) ? "" : search;
    const category = matchesPrice(item, filter) ? "" : filter;
    const discount = !matchesDiscount(item, discountFilter) && (filter !== "skipped" || category) ? discountFilter : "";
    const unavailable = !matchesAvailability(item, availability);
    const blocked = query || category || discount || unavailable;
    // A background update can change which controls hide the game while the dialog is open.
    if (blocked && (!approved || approved.query !== query || approved.category !== category || approved.discount !== discount ||
        approved.unavailable !== unavailable)) {
      pendingReveal = {id, query, category, discount, unavailable};
      $("reveal-title").textContent = `${item.name} is hidden in the comparison`;
      const reasons = $("reveal-reasons");
      reasons.replaceChildren();
      if (query) reasons.append(node("li", `Clear the wishlist search “${query}”.`));
      if (category) {
        const active = [...document.querySelectorAll('#wishlist-panel [data-filter]')].find(el => el.dataset.filter === category);
        reasons.append(node("li", `Change the “${(active.querySelector(".filter-label") || active).textContent.trim()}” filter to “All games”.`));
      }
      if (discount) reasons.append(node("li", "Change the regional discount filter to All discount values."));
      if (unavailable) reasons.append(node("li", "Set Availability to Any."));
      $("reveal-confirm").textContent = reasons.children.length > 1 ? "Apply changes and show game"
        : query ? "Clear search and show game" : category || discount ? "Clear filter and show game" : "Show game";
      if (!reveal.open) reveal.showModal();
      $("reveal-title").focus();
      return;
    }
    if (reveal.open) reveal.close();
    if (blocked) {
      if (query) $("search").value = "";
      if (category) setWishlistFilter("all");
      if (discount) setWishlistFilter("any");
      if (unavailable) availability = "all";
      render();
    }
    const row = rowCache.get(id)?.row;
    if (!row || !$("rows").contains(row)) return;
    setCompact(true);
    clearTimeout(highlightTimer);
    highlightedRow?.classList.toggle("located-game", false);
    highlightedRow = row;
    row.classList.toggle("located-game", true);
    row.tabIndex = -1;
    row.focus({preventScroll:true});
    const box = row.getBoundingClientRect();
    window.scrollBy({top:box.top - Math.max(0, (window.innerHeight - box.height) / 2), behavior:"instant"});
    highlightTimer = setTimeout(() => {
      row.classList.toggle("located-game", false);
      highlightedRow = null;
    }, 1800);
  }
  $("reveal-cancel").addEventListener("click", () => reveal.close());
  reveal.addEventListener("close", () => { pendingReveal = null; });
  $("reveal-confirm").addEventListener("click", () => {
    if (pendingReveal) viewGame(pendingReveal.id, pendingReveal);
  });
  function retryQueue() {
    if (!paused || comparisonCoordinator.busy) return;
    paused = false; save(); schedule(); refreshControls();
  }
  function refreshControls() {
    refreshMatches();
    const kind = inputKind(input.value).kind;
    $("clear-game-search").hidden = !input.value;
    input.disabled = false;
    $("analyze").hidden = false;
    $("analyze").textContent = kind === "profile" ? "Compare regional prices" : kind === "search" ? "Search games" : "Add";
    $("analyze").disabled = searching || (kind === "profile" && comparisonCoordinator.busy);
    $("games-retry").hidden = !paused || !queued.size;
    $("games-retry").disabled = comparisonCoordinator.busy;
    $("games-pending").replaceChildren();
    for (const [id, name] of queued) {
      const row = node("li"), cancel = node("button", "Remove from queue"); cancel.type = "button";
      row.append(node("span", `${name} · App ID ${id} · ${batch?.ids.includes(id) ? "Checking" : paused ? "Waiting for retry" : "Queued"}`));
      cancel.disabled = Boolean(batch?.ids.includes(id));
      cancel.addEventListener("click", () => {
        queued.delete(id); readding.delete(id);
        if (!queued.size) paused = false;
        save(); refreshControls();
      });
      row.append(cancel); $("games-pending").append(row);
    }
  }
  function schedule() {
    if (batch || paused || !queued.size) return;
    if (!comparisonCoordinator.busy) { flush(); return; }
    comparisonCoordinator.whenIdle("wishlist-additions", flush, () => !batch && !paused && queued.size > 0, -1);
  }
  function add(id, name = `Steam app ${id}`) {
    if (!validId(id)) { message("Enter a valid Steam App ID or a Steam /app/ URL."); return; }
    automaticExampleDismissed = true; comparisonCoordinator.cancel("wishlist-example");
    if (queued.has(id) || items.some(item => item.app_id === id) && !wishlistRemovals.has(id)) {
      message("That game is already in this comparison or its queue."); return;
    }
    const ids = new Set([...items.map(item => item.app_id), ...queued.keys(), id]);
    if (ids.size > 1000) { message("This comparison supports up to 1,000 games. Remove a game before adding another."); return; }
    removalNotices.undo("wishlist", id);
    if (items.some(item => item.app_id === id)) return; // Undo restored the original row.
    if (wishlistRemovals.has(id)) readding.add(id);
    queued.set(id, name); save(); refreshControls();
    message(comparisonCoordinator.busy ? "Game queued. It will start when the current comparison finishes." : "Starting comparison…");
    schedule();
  }
  async function flush() {
    if (batch || paused || !queued.size || !comparisonCoordinator.claim("wishlist")) return;
    if (wishlistExpired && !displayedWishlist && lastRequest?.app_ids) {
      comparisonCoordinator.setBusy("wishlist", false); paused = true;
      message(additionText.restoreFailed); save(); refreshControls(); return;
    }
    const selection = displayedWishlist?.request || (items.length && lastRequest) || currencySelection();
    if (!validCurrencies(selection)) { comparisonCoordinator.setBusy("wishlist", false); paused = true; message("Choose comparison currencies, then retry the queued games."); save(); refreshControls(); return; }
    // A queued ID can have arrived in the comparison we just waited for.
    const retained = [...items, ...wishlistRemovals.pendingIds().map(id => wishlistRemovals.pending(id).item)];
    const existing = retained.map(item => item.app_id);
    if (retained.length > items.length) existing.sort((a, b) => wishlistArrivalOrder.get(a) - wishlistArrivalOrder.get(b));
    for (const id of existing) { queued.delete(id); readding.delete(id); }
    const ids = [...queued.keys()];
    if (!ids.length) {
      comparisonCoordinator.setBusy("wishlist", false); save(); refreshControls(); return;
    }
    const appIds = [...new Set([...existing, ...ids])];
    if (appIds.length > 1000) { comparisonCoordinator.setBusy("wishlist", false); paused = true; message("The loaded wishlist and queued games exceed 1,000 games. Remove games, then retry."); save(); refreshControls(); return; }
    const added = new Set([...(lastRequest?.added_app_ids || []), ...retained.filter(item => item.manually_added).map(item => item.app_id), ...ids]);
    const body = {identifier: existing.length ? lastRequest?.identifier || "selection" : "selection", home: selection.home,
      regions: [...selection.regions], order: lastRequest?.order || $("wishlist-order").value || "priority", offer_basis: selectedOfferBasis(), app_ids: appIds,
      added_app_ids: appIds.filter(id => added.has(id))};
    // Keep the full selection for explicit rechecks, never for this job.
    batch = {ids, request: body, job: null};
    const addition = {...body, identifier: "selection", app_ids: ids, added_app_ids: ids};
    setBusy(true); $("cancel").disabled = true; status("ADDING GAMES", true);
    $("progress").value = 0; $("progress-label").textContent = "Adding games… Current results remain available.";
    save(); saveWishlist(); refreshControls();
    try {
      batch.job = await request("/api/jobs", {method: "POST", body: JSON.stringify(addition)});
      save(); $("cancel").disabled = false;
      pollBatch();
    } catch (error) { fail(`${error.message} Queued games are saved; retry when ready.`); }
  }
  function fail(text) {
    batch = null; paused = true; save(); setBusy(false); status("ADDITION PAUSED");
    message(text); refreshControls();
  }
  async function pollBatch(tag) {
    const current = batch;
    if (!current?.job) return;
    try {
      const {data, scheduleNextPoll} = await pollJob(current.job, tag, pollBatch, {progressOnly: true});
      if (batch !== current) return;
      if (data === null) { pollTimer = scheduleNextPoll(); return; }
      $("progress-label").textContent = `Adding games: ${data.message}`;
      $("progress").max = Math.max(data.total, 1);
      $("progress").value = data.checked ?? data.items.length;
      if (!["complete", "partial", "cancelled", "failed"].includes(data.state)) { pollTimer = scheduleNextPoll(); return; }
      if (!["complete", "partial"].includes(data.state)) { fail(data.error || "Addition cancelled. Existing results remain available; retry queued games when ready."); return; }
      const wanted = new Set(current.ids);
      data.items = data.items.filter(item => wanted.delete(item.app_id));
      if (wanted.size) { fail(additionText.incomplete); return; }
      for (const id of current.ids) {
        queued.delete(id);
        if (readding.delete(id)) {
          wishlistRemovals.acceptAddition(id);
          wishlistArrivalOrder.delete(id);
        }
      }
      const combined = appendWishlistBatch(displayedWishlist?.data || {items, rates: currentRates},
        displayedWishlist?.welcome ? null : job, data, current.job);
      const selection = current.request;
      // Preserve the actual emitted order, including Price/Discount within the batch.
      const retained = new Set([...items.map(item => item.app_id), ...wishlistRemovals.pendingIds()]);
      selection.app_ids = [...selection.app_ids.filter(id => retained.has(id)), ...data.items.map(item => item.app_id)];
      selection.added_app_ids = selection.added_app_ids.filter(id => retained.has(id) || current.ids.includes(id));
      job = current.job; wishlistExpired = false; retryCurrency = null;
      displayedWishlist = {request: selection, data: combined};
      preserveComparisonScroll(() => applyWishlistSnapshot(combined, selection));
      batch = null; paused = false; save(); saveWishlist(); setBusy(false); status(combined.state.toUpperCase());
      notice(combined.warnings.join(" "));
      message(data.state === "partial" ? "Games added. Some prices failed; Retry comparison checks them again." : "Games added. Products without regional prices remain marked as uncompared.");
      refreshControls(); schedule();
    } catch (error) {
      if (error.status === 404) { fail("This addition expired. Existing results remain available. Retry to compare the saved selection."); return; }
      message("Connection interrupted. Reconnecting to the addition…"); pollTimer = setTimeout(pollBatch, 4000);
    }
  }
  async function submit() {
    cancelAutoSearch();
    const text = input.value.trim(), choice = inputKind(text);
    if (choice.kind === "profile") {
      if (comparisonCoordinator.busy) { message("Wait for the current comparison before loading another wishlist."); return; }
      if (!validCurrencies(currencySelection())) { message("Choose comparison currencies first."); return; }
      queued.clear(); readding.clear(); paused = false; save(); refreshControls();
      message(""); resetMatches();
      start({identifier: text, ...currencySelection(), order: $("wishlist-order").value}); return;
    }
    if (choice.kind === "invalid") { message("Use a Steam App ID or an /app/ store URL. Package and bundle links are not supported."); return; }
    if (choice.kind === "game") { add(choice.id); return; }
    if (searching) { searchDue = text !== activeSearch; return; }
    activeSearch = text;
    const version = ++searchVersion; searching = true; refreshControls();
    resetMatches(); message("Searching Steam…");
    try {
      const data = await request("/api/games/search", {method: "POST", body: JSON.stringify({query: text, home: displayedWishlist?.request.home || selectedHome()})});
      if (version !== searchVersion) return;
      for (const game of data.games) {
        if (!validId(game.app_id) || typeof game.name !== "string") continue;
        const row = node("li"), button = node("button"); button.type = "button";
        button.dataset.appId = game.app_id;
        button.dataset.name = game.name;
        button.dataset.labels = Object.values(matchLabels).join("\n");
        button.addEventListener("click", () => {
          if (button.disabled) return;
          expandMatches();
          if (queued.has(game.app_id)) retryQueue();
          else add(game.app_id, game.name);
        });
        const details = node("span", `${game.name} · ${game.kind} · App ID ${game.app_id}`);
        details.append(comparisonLink(`${game.name}, App ID ${game.app_id}`, () => viewGame(game.app_id)));
        row.append(button, details); matches.append(row);
      }
      const count = matches.children.length;
      message(count ? (matchCount[plural.select(count)] || matchCount.other)(count)
        : "No matches. Try another name or paste a Steam App ID.");
    } catch (error) { if (version === searchVersion) message(error.message); }
    finally {
      searching = false; refreshControls();
      if (searchDue) { searchDue = false; submit(); }
    }
  }
  window.gameAdditions = {submit, add, inputKind, refreshControls, refreshMatches, measureMatches,
    compactMatches: () => setCompact(true), get busy() { return Boolean(batch); },
    cancel: async () => {
      if (!batch?.job) return;
      $("cancel").disabled = true;
      try { await request(`/api/jobs/${batch.job.id}/cancel`, {method: "POST", body: "{}", headers: {Authorization: `Bearer ${batch.job.token}`}}); }
      catch (error) { message(error.message); $("cancel").disabled = false; }
    }};
  async function resumeAddition() {
    if (savedWelcome) {
      try {
        const snapshot = readWelcomeSnapshot(await request("/welcome.json"), storefronts);
        wishlistRemovals.restore(savedWelcome.removals);
        restoreWishlistView(savedWelcome.view || {}, savedWelcome.request.regions);
        const body = savedWelcome.request;
        savedWelcome = null;
        displayedWishlist = {request: body, data: welcomeComparison(snapshot, body, storefronts, pricesInCurrency), welcome: snapshot};
        applyWishlistSnapshot(displayedWishlist.data, body);
      } catch { fail(additionText.incomplete); return; }
    }
    if (wishlistRestore) await wishlistRestore;
    if (batch.request.app_ids?.some(id => !batch.ids.includes(id) && !wishlistRemovals.has(id)
        && !items.some(item => item.app_id === id))) { fail(additionText.incomplete); return; }
    setBusy(true);
    pollBatch();
  }
  input.addEventListener("input", () => {
    cancelAutoSearch(); searchVersion++; resetMatches(); message(""); refreshControls();
    const text = input.value.trim();
    if (inputKind(text).kind === "search" && text.length >= 2 && text.length <= 100) {
      searchTimer = setTimeout(() => { searchTimer = null; submit(); }, 4000);
    }
  });
  $("games-retry").addEventListener("click", retryQueue);
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null");
    for (const [id, name] of Array.isArray(saved?.queued) ? saved.queued.slice(0, 1000) : []) if (validId(id) && typeof name === "string") queued.set(id, name.slice(0, 300));
    for (const id of Array.isArray(saved?.readding) ? saved.readding.slice(0, 1000) : []) {
      if (queued.has(id) && wishlistRemovals.has(id)) readding.add(id);
    }
    paused = saved?.paused === true;
    if (saved?.batch && credentials(saved.batch.job) && validCurrencies(saved.batch.request) && Array.isArray(saved.batch.ids) && saved.batch.ids.every(validId)) {
      batch = saved.batch; setBusy(true);
      // A large snapshot or the example may still be loading on reconnect.
      resumeAddition();
    } else if (saved?.batch) paused = true;
  } catch (_) { paused = true; }
  if (queued.size && (!savedWelcome || batch)) { automaticExampleDismissed = true; comparisonCoordinator.cancel("wishlist-example"); }
  refreshControls();
  document.addEventListener("DOMContentLoaded", schedule, {once: true});
})();
