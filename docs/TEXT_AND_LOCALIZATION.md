# Text and localization decisions

This is the current reference for user-facing wording,
typography, and text alignment. Update the relevant decision when changing copy
or its presentation. English is the current interface language; a translation
system and language selector have not been implemented.

## English and Polish support

Plan for official Polish support alongside English. Keep interface language
independent of the baseline storefront. Use complete translatable messages
with placeholders, including accessible names and error messages. Preserve
monetary precision when formatting numbers, currencies and dates for a locale.
Use Polish plural rules for counts such as 1 gra, 2 gry, 5 gier, 12 gier and
22 gry. Check diacritics, wrapping, alignment and touch targets in both
languages on desktop and narrow screens.

## Regional App IDs

The comparison row uses the storefront title when coverage is complete.
For gaps that remain after matching, use the selected app's Steam Library
title if available. Preserve Steam's wording and suffixes. Keep the existing
restriction messages and tooltip layout.

The **How we compare** disclosure under **Why do Steam App IDs differ?**
describes the inference and how to inspect the actual IDs. The Polish
draft follows.

**Dlaczego identyfikatory aplikacji Steam się różnią?**

Gdy Steam ogranicza dostępność gry w danym kraju, możemy użyć lokalnej
ceny wydania bezpośrednio powiązanego z tą grą. Na podstawie tytułu
w sklepie i danych o twórcach oceniamy, czy to wydania tej samej gry.
Mogą się one różnić zawartością, językami i zasadami aktywacji.

Aby sprawdzić, którego identyfikatora aplikacji dotyczy każda cena,
najedź na tytuł lub grafikę, zaznacz je klawiaturą albo ich dotknij.
Jeśli w którymś sklepie nadal brakuje ceny, nazwa gry z biblioteki Steam
może pomóc rozpoznać wydanie.

Use the same styled tooltip for every comparison row. For a single ID,
show the number on the left and **Steam App ID** (**ID aplikacji Steam**)
on the right. Omit the native browser title. For a separate store destination
or verified regional edition, show
**Steam App IDs** (**Identyfikatory aplikacji Steam**) in a floating tooltip
on hover, keyboard focus or first tap of the title or artwork. Leave row
height unchanged. Use plain text and keep the original Steam link on the
game. Group localized country names by App ID in comparison order. Mark
the baseline beside its country only when priced. Show the selected ID
separately when it differs from the baseline or the baseline is missing.

Keep the full numeric ID in the left column, aligned with the first line
of its label. Wrap only the right column. Both columns share one grid
across the tooltip, including selections and store destinations.

| App ID | English | Polish |
| --- | --- | --- |
| 22490 | Poland (baseline) | Polska (region bazowy) |
| 22380 | United States, Germany | Stany Zjednoczone, Niemcy |
| {id} | Selected | Wybrana aplikacja |
| {id} | Germany · Store page | Niemcy · Strona w sklepie |
| {id} | Germany · No price | Niemcy · Brak ceny |

Use the document language independently of the baseline. Wrap long
lists within the viewport and allow scrolling for many countries.

## Active giveaways

Show **Free to keep** (**Bezpłatnie na zawsze**) in the relevant storefront.
For known deadlines add **Claim by {date}** (**Odbierz do {date}**) with a
localized date and time including UTC. Keep the 100% badge visible on narrow
cards when the regular price is known. The struck-through price is available
in expanded details. Omit prerequisite text.

## Expired giveaways and sales

Show **Offer ended. Recheck prices.** when a storefront loses its price.
If only a separate purchase offer expires, keep the valid game price visible.
The Polish review wording is **Oferta wygasła. Sprawdź ceny ponownie.**
Keep the country label on narrow cards and allow the message to wrap.
Use **Not compared** in the difference column and **Nie porównano** for
Polish review. Keep other valid prices aligned with their storefronts.
The existing recheck control starts the next live check.

## Privacy notice

The footer link **Privacy & Cookies** opens the static notice in a new tab.
The accessible name includes “(opens in a new tab)”. Use **Prywatność i pliki cookie**
and “(otwiera się w nowej karcie)” for Polish review. Keep the arrow decorative
and allow the link to wrap below the project description on narrow screens.

Keep the notice in `web/privacy.html` independent of app scripts. Explain
the session cookie and tab storage separately. Distinguish direct artwork
requests from server requests for searches, comparisons and rates. Update
the notice when the app’s storage, service providers or retention change.

## Browser session notices

Use the existing accessible status area. Give the next action in the same
message and allow wrapping on narrow screens. Polish text is for review.

| State | English | Polish |
| --- | --- | --- |
| Session busy | A comparison is already running in this browser. Wait for it to finish or cancel it in its original tab. | W tej przeglądarce trwa już porównanie. Poczekaj na jego zakończenie lub anuluj je w karcie, w której je rozpoczęto. |
| Session cookie unavailable | Allow cookies for this site to start a live comparison. | Aby rozpocząć porównanie aktualnych cen, zezwól tej witrynie na używanie plików cookie. |

## Product credits

Wishlist and owned-library credits appear below the game's artwork/title, in this order:

| Meaning | Current English text |
| --- | --- |
| Developer role label | Developer: |
| Publisher role label | Publisher: |
| Metadata still pending | Loading… |
| Metadata missing or an empty reported list | Unavailable |

These labels identify roles, so they remain singular even when multiple names
follow. Show all names reported by Steam in their supplied order. The current
English UI separates names with a comma and a space. Company names, product
titles, trademarks, and Steam App IDs are source data, not translatable UI copy.
Display source names as text; never interpret them as HTML.

Unavailable means that credit information is not available to display. It does
not claim that the product has no developer or publisher. Loading… applies to
pending metadata, not completed results with missing credits.

Developers catalogs show Publisher: credits; Publishers catalogs show Developer:
credits. Their optional credit-column mode uses the corresponding role heading.
Wishlist and owned library show both roles together.

## Credit alignment and typography

- Role labels and names occupy separate columns in a shared grid per wishlist/library
  game. Developer and publisher names start at the same position.
- Size the label column from its content, capped at 45% of the credit block.
  The names column uses the remaining space and allows wrapping. Long localized
  labels may wrap too; no width depends on the length of an English word.
- Wrapped names stay in the names column rather than restarting beneath a label.
  Keep all labels/names in reading order: developer label, developer names,
  publisher label, publisher names.
- Use the existing small, muted catalog-credit typography and spacing.
  Keep credits beneath the whole artwork/title link. They are supplementary
  information, not additional price-table columns.
- Use CSS grid/gaps and logical start alignment. Do not align text with padded
  spaces, nonbreaking-space runs, fixed character counts, or label-specific
  offsets. Preserve table-header/cell alignment and horizontal scrolling.
- Narrow layouts must wrap names within the credit block without widening the
  page. When adding right-to-left languages, set document language/direction and
  verify reading order and logical alignment in a browser.

Implementation: web/app.js (comparisonRow) and web/app.css
(.wishlist-credits). Catalog compact styling remains .catalog-credit.

## Table sorting

Headers cycle ascending, descending, then original loading order. Use A–Z/Z–A
for titles and lowest/highest for numeric values. Switching headers starts
ascending; Reset sorting is removed. Preserve keyboard activation, aria-pressed,
and aria-sort on the active column. Difference has two independent buttons in
one header, so expose direction on each button as well.
Make arrows 12x18px across screen sizes, muted when inactive.
Ascending lights the upper tip and descending the lower tip. Both gradients
fade to the inactive colour at 62% of the arrow height. Align all sort arrows
vertically in the lower desktop header row.

## Wishlist CSV attribution

The wishlist export checkbox reads **Include Steam profile URL or ID in CSV**.
It opts into writing the supplied profile identifier to `wishlist_profile`;
the value can be a profile URL or SteamID, and is blank when unchecked.

## Wishlist completion

Use **Example price comparison** (Polish proposal **Przykładowe porównanie cen**).
On the shared example, format the preparation date in the visitor's locale.
When manual games join the illustrative example, keep the two sources clear
in the existing wrapping attribution line. Addition progress counts new games only.

| English | Polish |
|---|---|
| Example games use illustrative prices and rates. Manually added games use live comparison data. | Ceny i kursy walut w przykładzie są poglądowe. Dla gier dodanych ręcznie pokazujemy dane z bieżącego porównania. |
| Could not load all games. Your queue is saved for retry. | Nie udało się wczytać wszystkich gier. Kolejka została zapisana. Możesz spróbować ponownie. |
| Could not restore the full comparison. Retry comparison to recheck the saved games. | Nie udało się przywrócić całego porównania. Ponów porównanie, aby sprawdzić zapisane gry. |

Keep the illustrative data label visible after changes to the currency selection.
The introduction attributes NBP rates to live comparisons only. The sample uses
initials when Steam artwork is unavailable and retains accessible Steam links.

| English | Proposed Polish |
|---|---|
| Illustrative prices and exchange rates · Prepared {date} | Przykładowe ceny i kursy walut · Dane z {date} |
| Loading the example comparison… | Wczytywanie przykładowego porównania… |
| Enter your public Steam profile above to compare your own wishlist. | Wpisz powyżej adres swojego publicznego profilu Steam, aby porównać ceny gier z listy życzeń. |
| The example could not be loaded. | Nie udało się wczytać przykładu. |
| Retry example ↻ | Wczytaj przykład ponownie ↻ |
| Check live prices ↻ | Sprawdź aktualne ceny ↻ |
| Ready to compare games. | Możesz już porównać ceny gier. |
| Illustrative discount for this example. | Przykładowa zniżka. |

After a live check, use **Curated sample of games** (**Wybrane gry**). Omit the
success banner. Keep warnings and identify manually added games in the heading.
The table footer shows counts only, including any hidden unavailable games.

Keep Complete as an accessible status outside the interactive price counts.
Hide the now-empty progress area. Active, partial, failed, cancelled and expired states retain their
progress/status presentation. Complete describes finished processing, including
checked products with unavailable prices; it does not promise full price coverage.

## Currency-update wording

Use **Update currencies** for the explicit action on a completed comparison in the
current tab. **Displayed: PLN against USD and EUR** identifies the snapshot in use;
the collapsed selector shows it only when the wishlist and selection differ. Pending
progress names the requested currencies without changing displayed price labels.
**Retry currency update** repeats a failed or cancelled selection. An expired
source is recreated automatically by Update currencies; progress identifies
Recreating the example or Reloading the wishlist while old results stay visible.

Keep these captions in the existing hint typography. The currency-panel action uses the
existing primary-button styling and a wrapping caption. Preserve column-header/cell
alignment, horizontal table scrolling and both compact and separate credit layouts.

## Catalog recovery wording

Use **National Bank of Poland (NBP)** in English and **Narodowy Bank Polski (NBP)**
in Polish. Explain publication frequency by currency without table codes.
Use **Cancel comparison** (**Anuluj porównanie**) without a stop symbol.

Use **Recheck prices** (Polish proposal **Sprawdź ceny ponownie**) after a
successful comparison in all three tabs. The adjacent information button uses
**How prices are checked** (**Jak sprawdzamy ceny**). Its link opens **How often
are prices and exchange rates updated?** (**Jak często aktualizujemy ceny i kursy
walut?**) in Methodology & Details. Allow the longer labels to wrap.

An interrupted price comparison
uses Retry comparison; catalog discovery/expansion uses Retry loading NAME, where
NAME is the supplied organization name rendered as text. Registry initialization
uses Retry loading catalogs. Currency updates use Retry currency update, including
partial technical failures. The action repeats original settings, so notices must
not imply it applies subsequent currency-panel edits. Search Steam remains the
name-search action. Place Recheck prices beside Search Steam and wrap long retry labels within the action area.

## Many-currency comparisons

Currency selection cards include decorative circular flags near their right edge.
Keep the currency code, currency name and representative country visible as text.
EUR uses the EU flag, while its country caption remains Germany; the flag does
not imply an EU-wide price. See [picker flag design](DESIGN_DECISIONS.md#currency-picker-flags).

Use **Find a currency or country**, **Select all**, and **Clear** for selection.
Place currency controls above the comparison, with **Selected:** identifying
the current choices. Place **Change currencies** below the summary. When
expanded, show **Update currencies** followed by **Cancel**. Use **Clear all**
for removing all alternatives and **Exchange rates** for the in-page link.
Polish proposals are **Zmień waluty**, **Zaktualizuj waluty**, **Anuluj**,
**Wyczyść wszystko** and **Kursy walut**. Automatic
collapse during submission preserves that request. See [layout decisions](DESIGN_DECISIONS.md#currency-setup-and-comparison-width).
The currencies panel contains selection/update guidance without a repeated app
description or decorative footer icon.
Use **Scroll other storefronts horizontally** as the top scrollbar's accessible
label. Headings pair a currency code
with its representative country; USD means United States and EUR means Germany.
For more than four alternatives the compact displayed caption gives the baseline
and storefront count; actual column headings and CSV retain every selected code.
For named currency lists, use "USD and EUR" for two alternatives and
"USD, EUR, and AUD" for three or more, with a comma before the final "and".
Apply the same formatting to selection, displayed-comparison and update captions.

On desktop, keep the regional area at least 510px wide. One selected currency
uses a centered 255px content slot, matching each slot in the two-currency view;
two currencies fill that area equally. Three or more use 170px slots. Apply the
same alignment to normal/sticky labels and both offer sets, including missing
observations. Between 701px and 1000px, stack identity above the price row
and use 125px regional slots.

At 700px and below, render each result as a card. Keep the title, baseline and
comparison visible during horizontal scrolling. Show one or two alternatives
at a time and label each price with its storefront. Put the original amount
under the converted price. Allow labels to wrap in expanded cards. Keep sale
badges visible and move regular-price notes into the expanded view.

Above 700px, keep the existing column order. Pin game/title and baseline on the
left and DIFFERENCE on the right; regional headings and both offer sets use the
same ordered slots. On narrow screens put identity above the price row, keeping
baseline and DIFFERENCE at its edges. Missing observations occupy their regional
slot rather than shifting other prices. The overall difference identifies the
cheapest selected alternative. Put **Cheapest alternative storefront** above
the currency and country and allow natural wrapping. Large catalog
metrics use **Regional statistics**.
Keep difference values and their captions 18px from the right cell edge on
desktop and 14px on narrow screens. This adds 6px of breathing room at the
background boundary. Long storefront labels stay on one desktop line where
space permits and wrap naturally on phones. Apply the extra inset to body cells
only; DIFFERENCE and its sorting controls retain symmetric header padding and
remain centered in the column.

On desktop, centre the price headings and Difference vertically beside the
wishlist search. Left-align **PRICE IN POLAND** (or the chosen baseline) with
its currency code, country label and price. Keep the conversion caption under
**OTHER STOREFRONTS**. The catalog header uses **Search loaded games**
(**Szukaj we wczytanych grach**). Its accessible name identifies the active role.
Align **Game name** with the titles below. The jump control pairs a circular
arrow with **Go to top** or **Top** when artwork is 86px wide. Both labels
can use **W górę** in Polish. Use the heading font size at medium weight.
The visible label names the whole button, including the icon. Its tooltip
reads **Jump to comparison statistics** (**Przejdź do statystyk porównania**)
and targets the active tab’s statistics stripe.
The sticky second row contains Game name, each currency and both Difference
controls. Only the bold label and arrow activate sorting. Provide accessible
names such as "Sort by price in Germany (EUR)" ("Sortuj według ceny w Niemczech
w EUR"). On phones, allow the alternative currencies to scroll horizontally.
Country codes now follow country names in both normal and sticky titles,
separated by a middle dot with a space on either side (United States · US).
Remove the country-code prefix from default and best-offer price rows. Keep the
converted price at the start and the original price at the end. On desktop,
use 16px semibold for baseline and converted prices and 13px regular in a
muted blue-grey for original prices. At widths up to 1000px, retain the
compact styling with 12px original prices. Keep the original currency code at the
same right edge across rows. Original amount and code form one unit that can
wrap together below the converted price when space is limited. Do not change
comparison arithmetic, sale-note currencies, or CSV values.

In Methodology & Details, **How are discounts calculated?** (Polish proposal
**Jak obliczamy rabaty?**) explains Steam percentages, calculated discounts
and effective savings. Keep the ≈ symbol in examples. Use the regular price
of the standalone game as the reference for effective savings.

Wishlist, Developers and Publishers use Availability (Dostępność) and
Discount uniformity (Jednolitość rabatów). Availability includes Any,
Available and Unavailable. The discount choices compare percentages,
including Same percentage (Taki sam procent) and Different percentage
(Inny procent).

Display options precede the full-width filter rows and
the centered price comparison buttons. All discount values (Wszystkie wartości
rabatów) clears only the discount filter. Same percentage
requires matching known percentages, including zero across every storefront.
Uncompared (Nieporównane) pauses discount filtering until another price is chosen.
Exchange rates shares the selection heading row. Only invalid currency selections
need a prompt beside the search label.

The methodology heading "What does this comparison include?" translates as
"Co obejmuje porównanie?".

For discounted games, show the current price, discount badge and crossed-out
regular price in that order. Use the same baseline unit for both prices
(e.g. zł). Other storefronts also show both amounts in the original currency.
Expanded mobile cards stack the regular prices. Collapsed cards omit them.
Keep the standalone game reference explicit for effective discounts.

Expanded mobile cards with a calculated game discount show one note above
the prices, even when several storefronts have calculated discounts. Use
"≈ Discount calculated from regular and current prices." (Polish proposal
"≈ Rabat obliczony na podstawie ceny regularnej i aktualnej."). Steam
percentages and effective offer savings alone do not trigger this note.

With best offers enabled, show Game price primary and Steam's best offer primary
radio labels under Primary offer. A cheaper alternative's discount badge uses
the word effective and a distinct purple style; its tooltip explains the regular
standalone game reference. Offer help explains that changing priority uses loaded
data and preserves the original loading sequence.

Primary and secondary offer blocks share their label, value and name bands across a game's
baseline, regional and difference cells. Compensate for wrapped default details
before the best-offer label; align the best-offer amounts and the sale details
following offer names. Missing or subscription offers retain their value slot.
Measure actual wrapping after render/width changes so bands can shrink as well
as grow, preserving original-price alignment and the existing default-offer view.
On narrow screens retain the identity/credit rows above the price headings and
reserve enough space below wrapped group labels for their conversion caption.

The horizontal scrollbar sits above each comparison and spans only the visible
regional columns, excluding pinned identity, optional credits, baseline and
DIFFERENCE. Keep it sticky at the viewport top within that comparison section.
Use a muted blue thumb and dark blue track for this scrollbar and the vertical
currency pickers. The redundant scrolling-arrow buttons and caption are removed;
the native scrollbar and table retain keyboard navigation.
Baseline and converted regional game amounts share font family, size, weight,
line height and vertical starting position; their sale notes start together too.
Keep compact country labels inline with amounts on narrow screens.

## Best-offer display control

Place **Show Steam's best purchase offers alongside game prices** directly above
the comparison table in every tab. Wishlist and both catalog tabs place the primary offer choices beside the checkbox when space allows.
The internal library retains its unavailable products checkbox.
In Developers and Publishers, place **Show free products** (**Pokaż bezpłatne
produkty**) with the credit and best-offer checkboxes. Use **Free product**
(**Bezpłatny produkt**) for the uncompared row when all selected stores
confirm a free listing. Keep mixed rows visible. Use **Free listing**
(**Bezpłatnie**), **Region restricted** (**Blokada regionalna**) or
**Price unavailable** (**Brak ceny**) in the relevant storefront cell.
Retain the storefront name on narrow cards. Use **Not compared**
(**Nie porównano**) for the difference when no verdict is possible.
Both catalog CSV buttons reference a visible explanation that free products
are excluded even when shown (**Bezpłatne produkty nie trafiają do pliku CSV,
nawet gdy są widoczne w tabeli**). Match checkbox typography; narrower
layouts wrap complete controls and allow the long offer label to wrap naturally.

Place a small blue circular i button immediately after the offer label, outside
its checkbox label so it never toggles the checkbox. It opens the existing
explanation in a rounded blue popup rather than a permanently visible panel.
Keep the popup within the viewport, associated through aria-controls and
aria-expanded, and retain the checkbox's unique help-text association. Support
Enter/Space activation and toggling closed. Center the i with its label text.
Use a nonmodal pale-blue dialog with dark text, rounded corners and separate
paragraphs. Emphasize the opening sentence. A contrasting-blue circular X overlaps
the top-right corner, with enough viewport clearance to keep it accessible;
focus the X on opening and return focus to the i when closing with X or Escape.
Outside clicks and focus changes leave help open. Center it on the trigger,
clamp to viewport edges on opening or resizing a visible trigger, and let it
scroll with the page. Preserve its attachment during layout shifts such as
opening currency setup; do not pull it onto the screen when its trigger moves offscreen.
Only one explanation is open at a time; reading help fetches nothing.
Use a labelled checkbox, a unique help-text association and the local table/list
as its controlled region. All copies reflect the same saved display setting;
changing one rerenders loaded results without fetching more prices. The internal
library copy remains inside its disabled/hidden panel during normal use.

## Owned-library wording

These decisions apply to the internal prototype. Its tab and profile form are
hidden by default pending authenticated live QA; do not advertise it as available.

Use Owned library for the tab immediately after Your wishlist. The table uses
Your library comparison. Name is the default loading order; Steam order means
the order returned by the API, not purchase date, playtime, or wishlist priority.
Explain that these are current storefront prices, not historical purchase prices.
Keep missing credentials and unavailable Game details distinct from an explicitly
empty library. Include library profile is opt-in and off by default.
The required server-side key setup is explained next to the profile input; bound
its text beside/below the comparison button so it cannot squeeze the input.
The wishlist row renderer and existing credit/table styles are shared, including
narrow-screen scrolling and matching header/cell boundaries.

## Wording and translation boundaries

- Prefer concise, plain, sentence-case labels and complete explanatory sentences.
  Table headings may retain their established uppercase visual style.
- Role and state labels are translatable; supplied company names are preserved.
  Translate the complete label, including punctuation appropriate to the locale.
  Preserve the Unicode ellipsis in the current English loading label.
- When a translation layer is introduced, use stable message keys and named
  placeholders for complete messages. Avoid building translated sentences by
  concatenating English fragments. Candidate credit keys are
  credits.developer_label, credits.publisher_label, credits.loading, and
  credits.unavailable; these are proposed keys, not existing runtime APIs.
- Use locale-aware display formatting for lists, dates, and numbers when adding
  languages. Currency codes and storefront identity must remain explicit:
  Germany is the selected EUR storefront, not every EUR storefront.
- Keep the public product name Steam Currency Comparer and existing technical
  package/environment-variable names consistent with README.md.

## CSV and technical identifiers

UI translation must not silently translate API keys, enum values, session-storage
keys, region/currency codes, CSV column names, or CSV schema identifiers.
CSV schema 1 remains a stable analysis format: decimal points, true/false,
UTC timestamps, and semicolon-separated credit lists. Preserve source names,
missing-value semantics, and spreadsheet formula escaping. See
[USAGE.md](USAGE.md#shared-csv-schema).

## Field captions and loading-order controls

Loading order and the currency search label share the 6px
caption inset documented in [frontend design decisions](DESIGN_DECISIONS.md).
Wishlist, developer and publisher prompts share 23px, weight-550 typography.
Align them with the input border's outer start edge and leave 8px to the input. Search Steam shares the blue
primary-action design and desktop position of Compare regional prices.
Keep field borders, text padding and label associations intact.
The wishlist profile prompt, legends, checkboxes and inline filters use their own
patterns. The hidden library dropdown shares the Loading order treatment.

Keep the dropdown chevron inset from its rounded right edge and vertically
centered, with reserved space for the selected text. Its custom visual indicator
retains native select/keyboard behavior; forced colors restores the system arrow.

## Action and link arrows

The Compare regional prices button and Exchange rates heading have no decorative
arrows. Comparison actions use a compact 200px desktop button; retain the full-width
phone layout and the shared start/cancel action slot. A heading without an icon
keeps the section-label typography.

The header uses one weight for the full Steam Currency Comparer name. The two
opposing price tags share an SVG with the favicon. The adjacent name labels
the home link, so the image has an empty text alternative.

The underlined How we compare link leads to Methodology & Details on the same page.
The currency section ornament and empty states still need a separate arrow review.
Do not add arrows to ordinary actions or headings without a clear purpose. External
Steam/NBP links and functional sort/dropdown indicators have distinct meanings;
their review should preserve those cues and accessible controls.

The NBP source link places its external-link arrow in a separate, vertically
centered inline-flex item with a small gap. Hide that decorative character from
assistive technology; keep the source name, destination and new-tab behavior.
Game-title arrow styling remains a separate typography decision.

## Shared profile and game input

The wishlist input label is "Steam profile, game ID, store URL or game name".
Its placeholder is “Profile URL, SteamID64, App ID, store URL or game name” (“URL profilu, SteamID64, App ID, URL sklepu lub nazwa gry”).
On phones, shorten this to “SteamID64, App ID or game” (“SteamID64, App ID lub gra”).
The hint reads “Enter a profile URL or 17-digit SteamID64 to load a public wishlist.”
For Polish review, use “Aby wczytać publiczną listę życzeń, wpisz adres profilu lub 17-cyfrowy SteamID64.”
The ID loads a wishlist directly. Name searches in this field find games.
When profile results are present, replace it with "Loaded wishlist: {profile}" (Polish
"Wczytana lista życzeń: {profile}"). Adding games or editing the input preserves this attribution.
The submit label follows the input: "Compare regional prices", "Search games" or
"Add". Name search runs after four seconds without typing and remains available
through explicit submission. Game search actions precede the name visually and
in keyboard order, including on phones. Reserve space for the widest translated
state so titles stay aligned. Accessible names include the product name and App ID.

Use "Steam game matches" for the list and "Clear search" for the clear
button. Polish equivalents are "Wyniki wyszukiwania gier na Steam" and
"Wyczyść wyszukiwanie". Count matches using locale plural rules
(1 matching game, 2 matching games, 1 pasująca gra, 2 pasujące gry,
5 pasujących gier).

| Game search action | English | Polish design reference |
| --- | --- | --- |
| Available | + Add | + Dodaj |
| Waiting for another job | Queued | W kolejce |
| In progress (spinner with accessible text) | Adding… | Dodawanie… |
| In the comparison | ✓ Added | ✓ Dodano |
| Retry one queued game | ↻ Retry | ↻ Ponów |
| Retry the entire queue | Retry all | Ponów wszystkie |

Added means the game is in the comparison, including when its price is
unavailable. Removing it restores Add and Undo restores Added. Manual rows
use "Manually added". Catalog actions share the Add, Adding, Added and Retry states.
For an added catalog, show **View in comparison ↓** (Polish proposal
**Pokaż w porównaniu ↓**) below the name. The accessible label includes the
organization and role, for example “View in comparison: Techland, Developer”
or “Pokaż w porównaniu: Techland, producent”. Allow the action to wrap.

"View in comparison" locates the game by Steam App ID. When a game is hidden,
the dialog names the conflicting wishlist search, filter or availability
setting. Show only the changes needed to reveal the game. Give Cancel and
the confirmation action equal visual weight and allow both labels to wrap.
Cancel and Escape leave the comparison unchanged.

The catalog averages and medians explanation lives under **How are catalog
averages and medians calculated?** (**Jak obliczamy średnie i mediany w katalogach?**).
Distinguish the unique game count for the tab from each catalog’s own statistics.

Catalog matches use the same separate results block and row styling as Wishlist.
Use "Choose a developer to add to the current comparison." and "Choose a publisher
to add to the current comparison." above their respective lists.

The required-field validation popup is browser-native. Its warning icon and
typography are controlled by the browser; app CSS does not position them.

## Verification when text changes

Check long names, multiple names, missing/pending metadata, desktop and narrow
layouts, and table-column alignment. Translation work should additionally check
long localized labels, non-Latin text, right-to-left reading order, and the
language/direction metadata. Record meaningful wording/layout decisions here;
keep implementation history in Git and CHANGELOG.md.

## Organization URL wording

Catalog prompts read “Find a developer by name or Steam URL” and “Find a publisher
by name or Steam URL”. Keep Search Steam and Add as separate actions. Resolution
messages identify verified credit roles; a homepage URL prefix is not sufficient
to call an organization a developer or publisher. The role warning is titled
“Check the catalog tab” with “Stay here” and “Open Developers”/“Open Publishers”.
An unverifiable URL offers exact-name search without claiming the organization
has no products. Supported URL formats and bounded discovery are documented in
USAGE.md rather than technical detail inside the comparison workflow.
