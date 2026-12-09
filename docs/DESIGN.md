# Замч — design brief

This is a working tool for someone about to drive from Улаанбаатар to Мөрөн in
January, often on a mid-range Android phone with a weak signal. It should feel
like a well-made road atlas with a forecast in it, not like an app template.

## Rules (from the brief; not negotiable)

- Every visible feature works end to end. No placeholder data, no "coming
  soon", no invented numbers. If something cannot be finished, it is removed.
- No emoji. No decorative gradients, glassmorphism, glows, or stacks of
  shadowed rounded cards. No icon next to every heading. No illustrations.
- No tourist-brochure Mongolia (gers, horses, Chinggis, blue-sky steppe,
  traditional script or patterns as decoration).
- No pop-ups on load, no layout jumps, no sounds, no confetti or bouncing.
  Motion only where it explains something, and it honours
  `prefers-reduced-motion`.
- Loading, empty, error and offline states are designed and written.
- Fast on a cheap Android phone on a weak connection. Works with a keyboard and
  a screen reader. Text meets WCAG AA contrast.

## Typeface

**IBM Plex Sans Variable**, for everything, self-hosted as one subset file
(`src/assets/fonts/zamch-sans-wght.woff2`, about 36 KB, preloaded): every
character the app renders (ASCII, Cyrillic with Ё Ө Ү, the punctuation and
signs it uses, Ö Ü for Latin search), the weight axis cut to 400–600, built
by `src/assets/fonts/subset.py` from Google Fonts' `IBMPlexSans[wdth,wght]`
(its internal name is «Zamch Sans», as the OFL asks of a modified font; the
CSS family keeps the Plex name). `@fontsource-variable/ibm-plex-sans` is
used only to draw the app icons at build time. Its figures are tabular by
default, so times and distances line up in the timeline without extra
features. Weights: 400 text, 500 labels and controls, 600 headings and key
numbers (a request for 700 gets 600, never a faked bold). No all-caps
Cyrillic; no letter-spaced labels.

Sizes are in rem with unitless line heights (`--t-s: 0.875rem/1.4286`), so
text a reader enlarges keeps its spacing; the table gives the px values at the
default 16 px. Charts read their label size from CSS, never from a constant.

| Token | Size / line height | Use |
| --- | --- | --- |
| `--t-xs` | 12 / 16 | attributions, axis labels |
| `--t-s` | 14 / 20 | secondary text, timeline details |
| `--t-m` | 16 / 24 | body, inputs (16 px avoids iOS zoom) |
| `--t-l` | 20 / 26 | section headings |
| `--t-xl` | 28 / 32 | the key numbers: arrival time, distance, duration |

Map labels use the same typeface: MapLibre draws them on the device from the
page's own font (no glyph files to download).

## Colour

Paper and ink, like a printed road atlas. **Colour is reserved for
conditions**, with one exception: the good hours of the departure grid
(below). The route itself is ink. Interactive elements use ink
(solid ink buttons, underlined links) and a distinct focus ring. Paved and
unpaved are told apart by line style (solid vs dashed), never by colour alone.

| Token | Light | Dark | Meaning |
| --- | --- | --- | --- |
| `--paper` | `#F5F4F0` | `#111316` | page background |
| `--surface` | `#FFFFFF` | `#1A1D21` | inputs, popovers |
| `--ink` | `#15171A` | `#ECEDEE` | primary text, route line, primary buttons |
| `--ink-2` | `#4A5059` | `#B4B8BF` | secondary text |
| `--ink-3` | `#646973` | `#8E939B` | meta text (≥ 4.5:1 on paper) |
| `--line` | `#D8D6D0` | `#2B2F35` | hairlines |
| `--line-strong` | `#8A877F` | `#666B73` | input and control edges (≥ 3:1 on paper and surface) |
| `--focus` | `#1F5EDB` | `#7FA8FF` | focus ring (2 px, offset 2 px) |
| `--night` / `--night-tint` | `#34363C` / `#DFE0E3` | `#C9CCD3` / `#2B2E34` | driving in the dark: neutral, never a hue, so it is never read as cold; hatched where drawn as a band |
| `--cold` / `--cold-tint` | `#0A5FB4` / `#DCE9F7` | `#7DB8F5` / `#16314D` | extreme cold |
| `--caution` / `--caution-tint` | `#8A4B00` / `#F7E6C8` | `#F2B85C` / `#3D2C10` | wind, snow, blizzard, poor visibility |
| `--severe` / `--severe-tint` | `#A61B1B` / `#F6D9D5` | `#FF8A7A` / `#4A1F1A` | severe thresholds |

The departure grid uses three steps. **«Тохиромжтой»** is a muted green,
`--score-2` (light `#13482F`, dark `#84CCA6`); **«дунд зэрэг»** a grey,
`--score-1` (light `#8F8B82`, dark `#5D636B`). Each is ≥ 3:1 against the
paper and against the other (light: green 9.56, grey 3.09, green on grey
3.10; dark: 9.9, 3.07, 3.23), checked by `results/hours-contrast.test.ts`
in both themes. The good hours used to be the darkest ink, which on this
page means darkness (the hatched night band in the strip, the night band
on the map), so a good morning read as a night drive; a hue tells them
apart. A lighter green (`#2F6B4F`) cannot reach 3:1 against any grey that
is itself 3:1 on the paper, hence the deep one. «Тохиромжгүй» hours are drawn in
`--severe-tint` with a 1 px `--severe` edge (6.8:1 on paper in light, 8.1:1
in dark), so they never look like empty paper. Rows carry no frame. Past
hours are not drawn at all (blank paper only ever means time already past);
hours beyond the forecast are dashed. A numbered entry of the list carries
its number in its cells only when it has at most 3 hours. In forced-colors
mode the steps become CanvasText fill, GrayText fill and an outline, the
chosen hour a Highlight ring, and the legend follows.

The plain colour is safe for text on paper; the tint is for the background
of bands and chips, with the plain colour as text on it. Check every pair
you use against WCAG AA (4.5:1 for text, 3:1 for graphics) in both themes.

Dark mode is a real theme: its own map style, its own tints, no inverted
images. It follows the system setting, with a three-way control in the header
(«Харагдац: Автомат»; below 480 px the button reads «Харагдац» alone; options
Автомат / Цайвар / Бараан as drawn radios) stored in `localStorage` and
applied before first paint to avoid a flash. A selected segment of a
segmented control is solid ink in both themes (light ink in dark mode).

## Map

Two layers of map, so there is never a blank box:

- **Overview (SVG, from `data/outline.json`)**: the country, aimag borders,
  large lakes, trunk and primary roads and the aimag centres, drawn without
  tiles. It is the map on the home screen, offline, before the detail map has
  loaded, and when WebGL is missing or its context is lost (with a short
  note). Each trip end appears on it as soon as it is chosen; with a route but
  no detail map it draws the route too. Before a route exists, the
  suggestion highlighted in a place field's list (arrow keys or pointer) is
  marked in that end's place, so namesakes («Мөрөн» in three aimags) can be
  told apart.
- **Detail map**: MapLibre GL, loaded after a route exists. OpenFreeMap vector
  tiles (`https://tiles.openfreemap.org/planet`) from zoom 6, with our own
  light and dark styles: muted land and water, foreign land muted by a mask,
  thin solid aimag borders. Roads inside Mongolia come from the app's own road
  graph (`router.roads()`, classes by zoom, tracks and unclassified dashed);
  tile roads only outside Mongolia. No tile place labels (OSM names carry
  traditional script); place labels come from `places.json`, all aimag
  centres where they fit. A label always touches its own dot (no leader
  lines) and is nearer to its own dot than to any other; a label that cannot
  be placed so is dropped, and the dot stays. Priority: trip ends, the
  capital, aimag centres by size. Placement is a cheap greedy pass, computed
  once per layout, never on every plan update.
- The route in ink with a paper-coloured casing: paved solid, unpaved dashed,
  unknown surface dotted. A weather condition colours the route line itself.
  Darkness is a continuous neutral band under the casing, wider than it (the
  map's version of the strip's hatched band), so the surface code on the line
  stays readable at night; never ticks (they read as a railway), never blue.
  The darkness band is centred on the route line (the band and the line are
  simplified together). The legend lists only what is drawn and sits in the
  strip under the map, not over it, with «© OpenStreetMap» flush right at
  the end of its last row. A key for a mark drawn only from some zoom on
  (the small rings, «суурин газар» / «даваа», from zoom 7; «ШТС» from zoom
  8) is listed only while the mark is drawn; the zoom the legend follows
  changes only when a move has ended, so the strip never changes in the
  middle of a pinch (a hidden slot held for an absent key read as a gap).
  Once both ends are chosen the strip holds one row of keys before the
  route arrives.
- **Labels**: one label layout for both maps (`src/map/layout.ts`); the
  detail map draws every ring and label where the overview drew it, so the
  swap from overview to detail changes the drawing under the labels and
  nothing else: a 150 ms fade, instant under reduced motion. Stop labels
  never cross the route line or a hazard stretch. Every ring on the route
  has a name (when space is short the name goes without its time; a ring
  that cannot be named is not drawn): at the fitted view the trip ends and the aimag
  centres on the route are named, with their time; towns and passes from
  zoom 7. Tapping a stop opens a small popover with its conditions (its
  « · » separators stay at the end of a line). The trip's end labels are
  weight 600 in ink with a thin paper halo, always inside the map and off
  the route; when the chosen point and the route's end differ visibly, both
  maps join the two with the connector described below. A long route spans about 75–80 %
  of the map's width. During a pinch or drag the labels stay put and are
  placed again when the map comes to rest. On the phone home map (a 2:1 box,
  the country's own shape) every dot drawn has a name inside the border:
  about 10 of the 21 aimag centres fit at 360 px, spread west, middle and
  east.
- While the status strip covers more than half the map's width, the fit, «Замыг
  бүтнээр нь харах», the note and the overview leave room for it. A
  results row, strip segment or fuel row in focus (desktop) is marked with
  the focus colour (`--m-focus`) as a wash with a short bar across the
  route at each end, a stretch under 24 px as a ring: a style no legend key
  uses. A
  place the route ends short of (more than `SNAP_NOTE_M` from the road) is
  joined to the route's end by a dashed connector with a small ring, and is
  in the fitted view. Fuel stations from zoom 8 as open squares,
  under the route. A text button «Замыг бүтнээр нь харах» appears once the
  view has moved away from the whole route. On touch screens there are no
  +/− buttons (pinch zooms); with a mouse they stay.
- When the detail map loads: on its own only once the answer is on screen
  (the route there, the forecast arrived or failed or 8 s passed, the
  results painted, the page idle), so it never competes with the road
  network's download. It is not fetched on its own, and the overview carries
  the route with an underlined text button in the map's foot, «Дэлгэрэнгүй
  зураг харах (0.5 МБ)» (its slot is kept once the detail map is there, so
  nothing moves), with
  data saver on or on 2G, and on touch screens when the whole route fits
  only below zoom 6 (a long trip on a phone: there the detail map would draw
  the same outline without tiles). Short trips and all desktops get it on
  their own. Without WebGL 2 (or when MapLibre cannot create a context) the
  overview stays, with its own note.
- Desktop (≥ 1024 px): the results and the map are linked. Hovering or
  focusing a timeline row, strip segment, hazard chip or fuel row marks that
  point or stretch on the route and brings it into view; activating a stop on
  the map scrolls the column to its row (`src/app/focus.ts`).
- Attribution in its own strip under the map, always legible, 24 px targets:
  © OpenStreetMap, OpenFreeMap, OpenMapTiles.

## Layout

- **Phone (< 760 px)**: one column. A 48 px header (wordmark «Замч», «Замчийн
  тухай» link, theme control), the trip form, the answer, the map (40svh, min 240 px,
  max 420 px), then the results. Once a trip is chosen the form folds into a
  trip bar («Засах» opens it) so the summary is in the first screen; the
  answer's space is held while it loads, filled with the summary's own layout
  in placeholder form (no blank paper, no shimmer). The held space is sized
  for the usual answer, never for the rarest one, so no empty band is left
  under a usual answer: slots in rem for the darkness and surface lines and
  for two lines of the forecast's finding plus its extremes line, and, known
  from the inputs alone, the paved comparison, a snap note for a chosen
  place far from any road (`Place.snapM`), forecast coverage, the nonstop
  note of a trip whose ends are far apart (`mayRunLong`) and, offline, the
  stored forecast's age. Once the forecast has arrived or failed no slot
  keeps extra height, and every block is 16 px (`--sum-gap`) apart in every
  state, so no gap looks accidental. A longer answer (several conditions, a
  forecast from the stored copy while online) moves the map down once, by a
  line or two. The two number columns start at the same x in every state.
  The arrival in Ховд time sits on the «Хүрэх» line (screen readers hear the
  Улаанбаатар time first). A trip over 14 hours gets «Зогсолтгүй явахаар
  тооцсон. Ийм урт замд хоноглох тул үүнээс хожуу хүрнэ.» under the numbers. A final
  state (no route, offline without the road network) drops the placeholder
  dashes and their height and keeps only what happened: no answer is coming
  to fill the space, and a blank band reads as something missing. A forecast
  answered from the stored copy is said in the summary's forecast slot
  («Шинэ мэдээ ирээгүй тул өнөөдөр 08:34 цагт татсан мэдээг харуулж байна.»,
  two phone lines with «Дахин оролдох»), not in the dock; offline it is
  always said, however fresh the copy, and the dock stays quiet while a plan
  is shown. Recent trips
  («Сүүлд хайсан») sit under the form, above the map. Nothing is fixed over
  the content except the search suggestions while typing and the status
  strip at the bottom for news that arrives on its own (offline, a new
  version); the page keeps focus clear of it (`scroll-padding-bottom`).
- **Desktop (≥ 1024 px)**: a 440 px left column (520 px from 1280 px) that
  scrolls on its own (header, form, results), the map filling the rest of the
  viewport; the window itself never scrolls. The form folds into the trip bar
  here too once a plan exists, so the answer is above the fold at 1024×768.
- In between, the phone layout with a wider map.
- Spacing on a 4 px grid: 4, 8, 12, 16, 24, 32, 48. Side gutter 16 px on
  phones, 24 px from 760 px.
- Radius 6 px on inputs, buttons and chips. Sections are separated by
  hairlines and space, not boxes. A popover (search suggestions) gets a
  1 px border and the surface colour; no shadow stacks.

## The results, top to bottom

1. **Summary**: arrival time (big, its day above it: «Хүрэх: маргааш» over
   «09:30»), distance, driving time, paved / unpaved / unknown kilometres,
   and one line naming the most serious thing on the trip. The all-clear appears only when
   the forecast covers the whole trip; otherwise it says which part is covered.
   With the paved profile, one line compares it with the fastest route (or
   says the two are the same).
2. **The trip strip**: a horizontal bar the length of the trip, with stretches
   in darkness and hazard stretches marked, and the main stops labelled.
   Followed by the same information as text for screen readers and for
   anyone who prefers reading.
3. **When to leave** («Хэзээ гарвал дээр вэ?»): the best departures as a
   numbered list of up to three entries («Ойрын өдрүүдэд гарахад хамгийн
   тохиромжтой 2 хувилбар:»; with no good hour «Ойрын өдрүүдэд тохиромжтой
   цаг байхгүй. Хамгийн боломжийн 2 хувилбар:»), one line of reason each,
   and an hour grid for the forecast days. Hours equal on every ranking step
   form one entry, named by their windows («Баасан, Бямба 07:00»,
   «Өнөөдөр 10:00–17:00, Маргааш 08:00–17:00»; more than 3 pieces, or
   pieces over more than 2 days, shorten to the first and a count:
   «Өнөөдөр 14:00–16:00 болон өөр 5 хугацаа») with «Эдгээрийн алинд нь
   гарсан ч адилхан: …» and only what all of them share; an entry shows
   «· хүрэх 18:23» only when every option in it arrives at that time.
   Choosing it picks its earliest hour, and an entry of several hours ends
   the list. The grid: the legend first, under «Цаг бүрээр»; rows = days
   with a covered hour; 24 columns that fit the width with a scale every 3
   hours, or, below 480 px and on touch screens below 680 px, two rows of
   12 per day, each with its own scale (00 03 06 09 / 12 15 18 21) on ticks
   at the column edges, so every hour is labelled or next to a label (a
   cell is ≥ 22 px wide; scale labels over hours all past are hidden; a
   half-day row wholly past or beyond the forecast, and on phones one with
   fewer than 3 hours still to come, is left out unless it holds the chosen
   hour). On phones the first two days drawn are shown and the rest wait
   behind «Бусад өдрүүд (N)» (`aria-expanded`; folding them back keeps the
   button where it was), the chosen departure's day always drawn. Below
   352 px the list's «сонгосон» mark is hidden and the choice shows by the
   ring alone. Arrow keys move (up and down follow what is drawn, folded
   rows skipped; screen readers get one row of 24 per day, and a link skips
   the grid). The day names are one column as wide as the longest. Hovering
   a cell (with a mouse) rings it in 1 px ink. The steps are absolute, not
   relative: «тохиромжгүй» = a dangerous weather event on the road;
   «дунд зэрэг» = any other event to watch for, a start from 23:00 to 04:59
   («шөнө 23:00 цагаас хойш, 05:00 цагаас өмнө гарах»), or most of a short
   trip in the dark; «тохиромжтой» = none of these. Choosing
   one updates the plan and the URL without moving it under the pointer.
   The chosen departure shows the same numbers everywhere (list, grid line,
   summary, profile): the ranking reads each stop's own forecast as the plan
   does, and its darkness is the plan's printed darkness.
4. **Timeline**: start, aimag centres, towns (soum centres) and passes as
   full rows with ETA and the conditions at that moment, the weather line only
   where it changes; villages and roadside fuel folded into short lines with
   their own times or a time range, never one time beside a later place; rows where a hazard, darkness, the forecast's end or a
   long stretch without fuel starts or ends; a separator at each change of day.
   Fuel in a row is text, never a mark («−20° · 3 ШТС · Шунхлай», «Номгон ·
   1 ШТС»; two groups in one row are separated by «;»), and neighbouring
   groups of the same name within 20 km are one row.
5. **Profile**: elevation along the route and the temperature along it,
   drawn straight between forecast points by distance (each read at the
   time it is passed), with a dot at each forecast point and the stretch at
   or below −30° in the cold colour; the sentence names the coldest and the
   warmest forecast point with its place, distance and time («Урьдчилсан
   мэдээ авсан газруудаас хамгийн хүйтэн нь Баруунбүрэн орчимд −29° (314
   км, 19:57), …»), the warmest left out when the two differ by under 3° or
   lie under 20 km apart. Passes as numbered diamonds (numbers closer than
   14 px merge into a range, «1–3»), named in a numbered list under the
   chart. The table scrolls inside its own box on a narrow screen or with
   large text, never the page.
6. **Fuel**: known stations on the route and the longest stretch without one
   (on a trip whose longest gap is under 50 km: «Замд ШТС ойр ойрхон
   байна.»). On phones the full list is a closed «Бүх ШТС-ийн жагсаалт (N)»;
   from 760 px it is open. Stations inside a settlement are named after it
   («38 ШТС, Улаанбаатар»), near one «X орчим», else «Суурингаас гадуур».
7. **Share**: copy link, and the system share sheet where available, with a
   short plain-text summary.

## Numbers that agree

- Clock times are rounded to the nearest minute (23:59:40 reads 00:00, and
  its day with it), and a duration shown next to two shown times is their
  difference («18:05 – маргааш 08:30», 14 цаг 25 мин): the summary's driving
  time, the darkness (the sum of its shown stretches), shared text.
- Surface kilometres are rounded by largest remainder, so the parts add up
  to the total the summary shows (747 + 29 = 776), in the summary and the
  strip alike; a stretch within one km keeps a decimal.
- In the trip strip and timeline, separators («·», «,») end a line rather
  than start one, counts and units are joined by a no-break space, and
  ranges never break.

## Motion

Only: the determinate progress bar while the road network downloads, the map
fitting to a new route (instant under reduced motion), the 150 ms fade from
the overview to the detail map (the same view and labels, so the fade only
shows the tiles arriving; instant under reduced motion), and 120 ms colour
transitions on hover/focus. Nothing else moves.

## Accessibility

- The place inputs follow the ARIA combobox pattern (listbox, active
  descendant, Escape closes, Enter selects).
- Every chart has a text equivalent next to it (not only an aria-label).
- Hit targets ≥ 44 × 44 px on touch (a text button on a 24 px row, such as
  the detail-map button, reaches up over the row above where nothing else
  takes a tap, so the row keeps its height).
- Text enlarged to 200 % on a 360 px phone never leaves the screen or
  pushes the page sideways: the summary's durations wrap after «цаг», the
  first number column takes under half the width, the strip's keys stand
  over their values when the strip is narrower than 15em, a time range that
  ends on another day breaks after its dash only, a fuel row puts the place
  under its kilometres, the detail-map button wraps, and the profile's
  table scrolls inside its own box.
- Status changes (route found, forecast loaded, errors) are announced through
  one polite live region.
- Visible focus everywhere; the map container is focusable and can be skipped.

## Performance budget

- First paint without the map: ≤ 60 KB of JS gzipped. Now 69 KB (68.9 KB
  by vite's gzip; 62.1 KB before round 4), over by 9 KB: the forecast
  engine runs on the main thread for the summary; the label layout both
  maps share (`src/map/layout.ts`, `marks.ts`, about 9 KB minified) is
  drawn by the overview in the first paint; search ranking grew by 3.5 KB
  minified; and
  the summary's helpers (`results/summary-logic.ts`) are kept apart from
  the results' own (`logic.ts`) so the lazy chunk's code stays out of it.
- MapLibre is loaded in a separate chunk after first paint.
- The results below the summary are a separate chunk, asked for once a trip
  is chosen (about 20 KB gzipped).
- The graph (≤ 3 MB gzipped; 1.95 MB now) is downloaded only when it is
  needed, or on idle once the first place is chosen, in the form or from a
  link (not with data saver or on 2G: then only once both ends are chosen),
  with visible progress, and is cached.
- No layout shift: reserve space for the map and for results that are loading.
