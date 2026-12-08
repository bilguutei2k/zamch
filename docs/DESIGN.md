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
conditions.** The route itself is ink. Interactive elements use ink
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

The departure grid uses three steps, `--score-0/1/2`. The **best** step is
the most prominent in both themes (light: best `#2C2F35`, middle `#949087`,
worst `#FFFFFF`; dark: best `#E2E4E7`, middle `#6B717A`, worst `#1A1D21`),
≥ 3:1 between neighbours. The eye goes to the good hours, and the worst hours
never look highlighted in dark mode. Rows are framed once; cells carry no
outline of their own. The three hours in the numbered list carry their rank
(1, 2, 3) in the cell.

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
  no detail map it draws the route too.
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
  The legend lists only what is on the map and sits in the strip under the
  map, not over it, with the credits at the end of its last row when there
  is room. One exception: «ШТС» is listed whenever the detail map has
  stations on the route, also below zoom 8 where they are not drawn yet, so
  the strip (and the map) does not change height in the middle of a pinch. Stop labels never cross the route line or a hazard
  stretch: at the fitted view the trip ends and aimag centres are named with
  their time; towns and passes from zoom 7 (their rings from zoom 6 on touch
  screens); tapping a stop opens a small popover with its conditions. A
  place the route ends short of (more than `SNAP_NOTE_M` from the road) is
  joined to the route's end by a dashed connector with a small ring, and is
  in the fitted view. Fuel stations from zoom 8 as open squares,
  under the route. A text button «Замыг бүтнээр нь харах» appears once the
  view has moved away from the whole route. On touch screens there are no
  +/− buttons (pinch zooms); with a mouse they stay.
- With data saver on or on 2G the overview stays, with a button
  «Дэлгэрэнгүй газрын зураг харах (0.5 МБ)» that loads the detail map.
- Desktop (≥ 1024 px): the results and the map are linked. Hovering or
  focusing a timeline row, strip segment, hazard chip or fuel row marks that
  point or stretch on the route and brings it into view; activating a stop on
  the map scrolls the column to its row (`src/app/focus.ts`).
- Attribution in its own strip under the map, always legible, 24 px targets:
  © OpenStreetMap, OpenFreeMap, OpenMapTiles.

## Layout

- **Phone (< 760 px)**: one column. A 48 px header (wordmark «Замч», «Тухай»
  link, theme control), the trip form, the answer, the map (40svh, min 240 px,
  max 420 px), then the results. Once a trip is chosen the form folds into a
  trip bar («Засах» opens it) so the summary is in the first screen; the
  answer's space is held while it loads, filled with the summary's own layout
  in placeholder form (no blank paper, no shimmer), and its height does not
  depend on the trip (nothing trip-specific is added to the summary after
  routing; the parts that vary have slots sized in rem from the inputs
  alone: the paved comparison, a snap note, forecast coverage; the arrival
  in Ховд time sits at the end of the «Хүрэх» line). Short trips leave some
  space under the summary; that is the price of a map that never moves.
  A forecast answered from the stored copy is said in the dock, not in the
  summary. Nothing is fixed over the content
  except the search suggestions while typing and the status strip at the
  bottom for news that arrives on its own (offline, a new version).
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

1. **Summary**: arrival time (big, with its day when not the departure day),
   distance, driving time, paved / unpaved / unknown kilometres, and one line
   naming the most serious thing on the trip. The all-clear appears only when
   the forecast covers the whole trip; otherwise it says which part is covered.
   With the paved profile, one line compares it with the fastest route (or
   says the two are the same).
2. **The trip strip**: a horizontal bar the length of the trip, with stretches
   in darkness and hazard stretches marked, and the main stops labelled.
   Followed by the same information as text for screen readers and for
   anyone who prefers reading.
3. **When to leave** («Хэзээ гарвал дээр вэ?»): the best few departure times
   as a numbered list with a one-line reason each, and an hour grid for the
   forecast days (rows = days with a covered hour; 24 columns that fit the
   width, or two rows of 12 per day, labelled «00» and «12», below 480 px and
   on touch screens below 680 px, so a cell is ≥ 22 px wide; below 352 px
   the row labels and the list's «сонгосон» mark are hidden and the choice
   shows by the ring alone) in three steps, arrow keys to move (up and down
   follow what is drawn; screen readers get one row of 24 per day, and a
   link skips the grid). The steps are absolute, not relative:
   «тохиромжгүй» = a severe condition on the road; «дунд зэрэг» = any other
   condition, a night start, or most of a short trip in the dark;
   «тохиромжтой» = none of these. Choosing
   one updates the plan and the URL without moving it under the pointer.
4. **Timeline**: start, aimag centres, towns (soum centres) and passes as
   full rows with ETA and the conditions at that moment, the weather line only
   where it changes; villages and roadside fuel folded into short lines with
   their own times or a time range, never one time beside a later place; rows where a hazard, darkness, the forecast's end or a
   long stretch without fuel starts or ends; a separator at each change of day.
5. **Profile**: elevation along the route with the temperature you will meet
   at each point; passes labelled.
6. **Fuel**: known stations on the route and the longest stretch without one.
7. **Share**: copy link, and the system share sheet where available, with a
   short plain-text summary.

## Motion

Only: the determinate progress bar while the road network downloads, the map
fitting to a new route (instant under reduced motion), and 120 ms colour
transitions on hover/focus. Nothing else moves.

## Accessibility

- The place inputs follow the ARIA combobox pattern (listbox, active
  descendant, Escape closes, Enter selects).
- Every chart has a text equivalent next to it (not only an aria-label).
- Hit targets ≥ 44 × 44 px on touch.
- Status changes (route found, forecast loaded, errors) are announced through
  one polite live region.
- Visible focus everywhere; the map container is focusable and can be skipped.

## Performance budget

- First paint without the map: ≤ 60 KB of JS gzipped.
- MapLibre is loaded in a separate chunk after first paint.
- The results below the summary are a separate chunk, asked for once a trip
  is chosen (about 14 KB gzipped).
- The graph (≤ 3 MB gzipped; 1.95 MB now) is downloaded only when it is
  needed, or on idle after the first interaction (not with data saver or on
  2G: then only once both ends are chosen), with visible progress, and is
  cached.
- No layout shift: reserve space for the map and for results that are loading.
