# Development roadmap

These are development directions, without delivery dates or
release commitments. See the [README](../README.md) for current features, the
[usage guide](USAGE.md) for behavior and limitations, and the
[changelog](../CHANGELOG.md) for completed changes.

## Current frontend

The three comparison tabs share display controls, availability and discount
uniformity filters, an interactive price summary and responsive results.
Catalog searches can now jump directly to an added organization. See the
[usage guide](USAGE.md#developer-and-publisher-catalogs) for the current behavior.

## Completed in 0.16.1

- [Individual and queued additions](USAGE.md#add-individual-games) check only
  new games. Retain the previous comparison alongside the new results.

## Completed in 0.16.0

- Compare verified [regional editions](USAGE.md#regional-editions) in
  either direction. Show the local App ID for each price in the tooltip
  and CSV while keeping the original selection.
- Use Steam Library names when available for unresolved storefront gaps.
  Keep storefront titles for complete comparisons.

## Completed in 0.15.0

- Preserve regional quotes, listing flags and package terms independently.
  Distinguish paid purchases, free listings, temporary play and giveaways.
- Apply confirmed giveaway prices across the web app and CSV. Keep mixed
  storefront listings visible in both catalogs.
- Respect known offer deadlines in the cache and saved comparisons. Limit
  how long a failed refresh can reuse older observations.

## Completed in 0.14.0

- Explore a seven-game example across all 37 storefronts before requesting
  live prices. The footer links to the Privacy & Cookies notice.
- Longer comparisons give waiting jobs a turn between pricing batches.
  Each comparison retains its progress and loading order.
- Live comparisons share one unfinished job per anonymous browser
  session. Job access continues to require a private bearer token.

## Completed in 0.13.0

- Unchanged progress checks return an empty response. Active
  wishlist comparisons send newly checked rows through completion. Removing
  a game locally preserves incremental polling. Currency updates skip finalized
  exclusions and leave the original result intact.
- Wishlist currency updates and manual additions download
  progress while the previous table stays visible, then fetch the final result.
- Finished comparisons use compressed rows and a larger
  retention budget. Discarded results no longer use capacity needed by other
  comparisons.
- Cancelling a queued comparison frees its slot immediately
  so the same user can submit again when capacity permits.
- Price comparisons reuse a SQLite connection while each cache
  update commits independently.

## Completed in 0.11.0

Paired game/purchase offers with conditional primary-offer radios, effective
discounts relative to regular game prices, and primary-driven filters/statistics.
Price and Discount prepare and reuse the complete baseline. Top Selling, Release
Date and Review Score use Steam's sequence reconciled with basic membership.
Display checkboxes sit above filters across comparison tabs.
See [usage](USAGE.md#local-operation-and-loading-order) and
[research and chosen semantics](STEAM_WISHLIST_PRICE_DISCOUNT.md).

## Completed in 0.10.0

Developer/publisher fields accept supported Steam homepage and exact-credit search
URLs. Verified credit names appear below with Add; wrong-role warnings offer to
open the other tab. See [usage and limits](USAGE.md#organization-urls).

## Completed in 0.9.2

Catalog forms, search results, prompts and display controls share Wishlist's
styling and alignment. Five result filters apply within each catalog group.
Contextual retries recover interrupted comparisons, additions, page expansion
and initial catalog loading with retained settings.

## Completed in 0.9.1

Catalog tabs share wishlist-style search timing, left-side Add actions and result
sorting within groups. Entire catalogs support removal, Undo and private backend
cleanup. Search precedes currencies, display controls share a row, and expansion
arrows stay centered in both credit modes. See the usage and design references.

## Completed in 0.9.0

- Shared profile/game input, anonymous name search, additions and immediate-or-queued
  execution with no batching timer. Persistent selections, manual CSV attribution
  and removal/re-addition support.
- Active-work capacity separated from completed-result retention. Fair scheduling
  and measured abuse limits remain deployment work. See DEPLOYMENT.md.

## Completed in 0.8.0

Individual title removal excludes rows from the current comparison and CSV
immediately, with seven seconds of Undo. Thumbnail controls, the bounded notice
stack, catalog-wide membership removal and persistence are described in
[the usage guide](USAGE.md#remove-titles-from-a-comparison).

## Completed in 0.7.3

Baseline and comparison currency cards now include circular flags, with the EU
flag for EUR and Germany retained as its representative storefront. The artwork
loads from one bundled SVG sprite. Named currency summaries use commas and a
final conjunction, with the existing count summary for more than four alternatives.

## Completed in 0.7.2

Currency setup now sits above the full-width results, with draft discard on hide.
Wishlist search sits above the sticky sorting row. Each storefront sorts by its
displayed primary price. Filters and display choices share
a wrapping toolbar, with persistent, anchored best-offer help. Completion status
matches the checked-game count. Retry sits beside Compare regional prices, and
sorting headers cycle ascending, descending and original loading order with
compact directional indicators. Sticky storefront borders and spare desktop
identity width are aligned with the price columns. See the changelog for details.

## Planned improvements

### Interface clarity

The current layout stays in place. These are optional follow-ups for a future review.

- Evaluate a separate on-sale filter. Discount uniformity compares percentages
  across storefronts and includes a uniform 0%. Decide whether a sale must
  apply in the baseline, any storefront or every storefront.
- Compare compact per-currency averages and medians with the current catalog
  summaries. Check that sample sizes remain readable with many storefronts.
- Revisit right-aligned prices only if they improve scanning. Keep current and
  crossed-out amounts paired in their respective currencies.
- Review decorative arrows in currency setup and empty states. Preserve the
  direction cues for sorting, navigation and external links.
- Check singular and plural catalog counts in English and Polish, including
  a single visible product and filtered counts.
- Refresh the historical README screenshots when the next release layout is final.

### Loading performance

Investigate ways to show useful results sooner while keeping total loading time,
request volume and failure recovery under control:

- Compare batch sizes and smaller initial processing windows.
- Reduce the delay between results becoming ready and reaching the browser.
- Explore earlier display of complete, fresh cached rows while preserving order.

Keep default prices and best offers together in each published row. Preserve
request pacing, cache freshness, cancellation and result provenance. The
[existing measurement](STEAM_PRICE_PERFORMANCE.md) explains the baseline and its
limits; it does not guarantee the same performance for every list or storefront.

## Storefront availability

- [x] Preserve availability, explicit country restrictions, free status and
  missing prices separately for each storefront. Keep request failures distinct.
- [x] Resolve explicit Steam store destinations and verify direct regional
  parents. Keep the selected app and each local price source identifiable.
- [x] Discover regional children in batches and verify each local release
  under the same rules as a direct parent.
- [x] Keep distinct selected App IDs separate in the table, statistics and CSV.
- [x] Use the selected game's Library name for unresolved storefront gaps
  when available. Keep storefront titles for complete comparisons.
- [ ] Track standalone games and purchase offers independently. Check whether
  a cheaper bundle or package actually includes the game in each storefront,
  including cases where only one purchase option is available.
- [ ] Retain usable prices in partial comparisons. Define how the selected
  primary offer affects availability filters, differences, statistics and CSV
  before revising the interface.

## Future backend cache policy

These proposals are deferred. Current cache lifetimes remain unchanged.

- Replace the fixed 24-hour lifetime for NBP rates with checks based on each
  table's [publication schedule](https://nbp.pl/statystyka-i-sprawozdawczosc/kursy/informacja-o-terminach-publikacji-kursow-walut/)
  in Warsaw time. Account for holidays and publication delays. Compare the
  publication date with the cached table and retain the stale-data fallback.
- Consider extending successful Steam game searches with matches from 10 minutes
  to six hours per query and storefront. Keep successful searches with no matches
  at 10 minutes. Treat request failures separately from empty results.

## Deferred colour palette review

Evaluate the palette across Wishlist, Developers and Publishers before choosing
individual shades. Review in this order:

1. **Price meaning.** Compare savings, premiums, equality, Steam discounts,
   calculated discounts and effective offer discounts in the same table.
   Check that a sale badge cannot be mistaken for a cheaper storefront.
   Preserve signs, labels and symbols when colour differences are hard to see.
2. **Readability.** Check converted and original amounts, struck-through prices,
   storefront labels, missing sale details, stale data warnings and exchange-rate
   timestamps against their actual backgrounds.
3. **Actions and feedback.** Compare selected tabs, filters and currencies,
   sorting, keyboard focus, hover, disabled controls, queued additions, retry,
   Undo and the temporary highlight on a located game or catalog. Keep both choices in
   the reveal dialog equally prominent.
4. **Structure and identity.** Review panel boundaries, sticky columns, row
   dividers, mobile cards, popovers, loading artwork and the two price tags.

Use the same sample data for each candidate palette. Include mixed discounts,
unknown prices, long Polish labels, narrow screens and a wide comparison.
Measure text and control contrast, then check in greyscale and simulated
colour-vision deficiencies before selecting a palette.

## Deferred browser testing with Playwright

Revisit browser regression testing before a public beta. Keep the existing
Node.js frontend suite independently runnable and Playwright development-only.

- Start with Chromium, an isolated local server and synthetic API responses.
  Load the real HTML, CSS and JavaScript without contacting Steam or NBP.
- Cover profile submission, game search, currency changes, catalog navigation,
  sorting, filtering, cancellation and recovery after a failed comparison.
- Check desktop column alignment and scrolling, then phone card expansion,
  touch navigation and resizing across the mobile breakpoint.

Once these checks are stable, consider Firefox, WebKit and GitHub Actions.
For public deployments, evaluate staging tests and lightweight production
checks separately. Continue manual reviews for clarity and ease of use.

### Exploratory review and automated browser tests

An LLM can use Playwright to explore a running app. The choice is which
behaviours to explore afresh and which to capture in a repeatable test suite.

| Question | LLM-guided exploratory review | Automated Playwright tests |
|---|---|---|
| Does the page look balanced? | Can judge hierarchy, spacing and visual emphasis in context. | Screenshot comparisons flag changes against an approved baseline. A reviewer decides whether the change helps. |
| Is the interaction intuitive? | Can question labels and try unexpected paths. Validate usability assumptions with users. | Verifies defined outcomes, such as what happens to a pending selection when the panel closes. |
| Can it uncover unexpected issues? | Can follow a clue, change direction and investigate related screens. | Can catch unexpected errors and visual changes within the scenarios exercised. |
| Do headings align with prices? | Can spot drift and inspect browser measurements on demand. | Can assert pixel tolerances at set widths, scroll positions and locales. |
| Can it repeat hundreds of cases? | Coverage and observations can vary between runs. | Replays the same cases with controlled data. Tests and fixtures need maintenance. |
| Can it run after each commit? | Requires an agent workflow and model access for each review. | Can run unattended in CI once configured. Browser installation and execution consume runner time. |
| Can it simulate network failures? | Can explore recovery using mocks or browser tools when available. | Can reproduce timeouts, partial responses and retries with scripted routes. |
| Can it compare historical screenshots? | Can interpret differences when previous screenshots are available. | Can store baselines and flag differences automatically. Stable fonts, data and browser environments reduce noise. |
| Can it explain confusing behaviour? | Can propose reasons and alternatives for review. | Traces and screenshots show what happened. They do not establish how a user interpreted it. |
| Can it suggest and implement fixes? | A coding agent with project access can propose edits and verify them. | A test can reproduce a defect and verify its fix. Implementation is separate. |
| Does it require AI access? | Requires a model, either hosted or local. | Runs without a model or AI subscription. |

For example, explore whether users can tell which comparison a currency change
affects. Once the intended behaviour is agreed, automate the sequence of editing,
cancelling, reopening and checking the selection in each tab.

## Deferred stage: the user's owned library

The prototype is hidden and disabled during normal use. Successful authenticated
live validation is still required before considering it available. A configured
API key alone does not enable it.

Validation must cover:

- Authenticated retrieval, supported profile inputs and library-count limits.
- Public, private, unavailable and empty-library responses, plus rejected keys.
- Regional prices, credits, cancellation, retry and shared comparison locking.
- Saved-state restoration, filters, sorting, CSV attribution and narrow layouts.
- Exclusion of credentials and ownership mappings from logs and shared caches.

See [owned-library behavior](USAGE.md#owned-library) and
[retrieval research](STEAM_OWNED_LIBRARY_API.md) for its scope and limitations.
Automated fixtures complement, but do not replace, authenticated live validation.

## Longer-term exploration

- Currency changes during loading.
- Additional Steam regional USD pricing groups.
- Optional best-offer retrieval and verified regular prices for packages/bundles.
- A searchable developer/publisher directory with aliases and predictable ranking.

These ideas need further scope and feasibility work. They are not available
features or selected implementations.
