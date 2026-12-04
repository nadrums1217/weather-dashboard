# UX audit: Laws of UX

An audit of the dashboard as it was on 2026-12-04 (`main` at `f60746d`) against the 30 laws at [lawsofux.com](https://lawsofux.com/), and what the redesign changes because of each one.

## Before anything else: the live site was broken

`public/js/app.js` had a stray `}` in `displayCurrentWeather()`, which is a syntax error. The browser refuses to run the whole file, so every visitor saw `--°F` placeholders and "Last updated: Loading…" with no data at all. Other latent bugs would have surfaced once that was fixed:

| Bug | Effect |
| --- | --- |
| `daily.temperature_2m_max/min` read, but never fetched | 7-day forecast would throw on the first day |
| `switchTab()` used the global `event` | Tabs break in Firefox and on keyboard activation |
| Historical chart labels built from **hourly** timestamps, sliced to 30 | X axis showed 30 hours of one day under 30 days of data |
| `greenville-card` id referenced but never defined | Error path itself threw |
| `<base href="/weather-dashboard/">` | Site broke when opened anywhere but that exact path |
| "Difference" column showed `Math.abs` | Lost which city was wetter |
| Times parsed in the viewer's time zone | Wrong "now" hour for anyone outside Eastern time |

All of these are gone in the rewrite.

## Findings by law

Severity: **High** blocks or misleads, **Med** costs effort or trust, **Low** polish.

| Law | What the old UI did | Sev | What the redesign does |
| --- | --- | --- | --- |
| **Aesthetic-Usability Effect** | Generic neon-on-navy glass, emoji icons that look different on every OS | Med | A sky that follows the real sun at the selected city (night, twilight, golden hour, day) and the current weather; custom animated SVG icons in one style |
| **Choice Overload** | 13 charts and a 3-tab split on first visit | High | One trend chart with a metric switcher (5 choices), plus one monthly chart |
| **Chunking** | Six identical metric tiles, then two hourly lists, then a 24-row precip table | Med | Content grouped into five named cards: Now, Daylight, 10-day, Head to head, Trends |
| **Cognitive Bias** (confirmation) | Comparison table showed absolute differences only | Low | Head-to-head bars show both values and highlight the larger one in that city's color |
| **Cognitive Load** | Both cities' full detail rendered at once, side by side | High | One city in focus at a time; the other appears only where comparison is the point |
| **Doherty Threshold** (<400 ms) | Blank placeholders until Chart.js (~200 KB) and six JSON files loaded; then nothing, because of the crash | High | No chart library; shimmer skeletons appear instantly; numbers count up as data lands |
| **Fitts's Law** | Tabs at the top of a phone screen, 36 px tall | Med | Bottom tab bar in the thumb zone on phones, all targets ≥ 40 px; whole ribbon is a drag target; large slider thumb |
| **Flow** | Tab switches reset scroll and hid context | Med | Single scrolling page with scroll-spy nav, so nothing is hidden behind a tab |
| **Goal-Gradient Effect** | Nothing showed progress toward an event | Low | "Sunset in 6h 2m" countdown and a sun moving along today's arc; in the welcome the sun crosses the sky as you advance through the steps |
| **Hick's Law** | 3 tabs × 7 charts × 2 cities to scan | Med | Five nav items, two city buttons, five metric chips |
| **Jakob's Law** | Custom layout unlike any weather app | Med | Familiar patterns: big temperature + condition, horizontal hourly strip, 10-day list with temperature range bars, iOS-style segmented control |
| **Law of Common Region** | Metric tiles all identical boxes regardless of meaning | Low | Cards group related data; chips sit inside the hero they describe |
| **Law of Proximity** | Sunrise/sunset separated from any sense of daylight | Med | Sunrise, sunset, day length and twilight all live together in the Daylight card |
| **Law of Prägnanz** | Busy borders, glows, gradients on every element | Low | One card style, one shadow, one radius scale |
| **Law of Similarity** | Each chart picked its own palette | Med | Oneonta is always sky blue and Greenville always pink, in every chart, legend and bar |
| **Law of Uniform Connectedness** | Precip comparison was three unrelated lists | Low | Paired bars share a row and a label; ribbon overlays the other city's sunrise and sunset as a dashed line on the same axis |
| **Mental Model** | "Precipitation" tile showed the current hour but was labeled "Next 24h" | Med | Labels say exactly what the number is ("Rain, 24h" is the 24-hour sum) |
| **Miller's Law** | 6 metrics per city, 24 hourly rows | Med | 4 headline chips; hourly reduced to a glanceable strip with a temperature curve |
| **Occam's Razor** | Two cards, a 7-day grid, a precip table and a comparison table all repeated the same data | Med | Each number appears once, where it is most useful |
| **Paradox of the Active User** | Nothing explained | Low | People skip tutorials, so the first-run welcome is 3 short, swipeable, skippable cards shown once (reopen from "How it works" in the footer). Everything else is discoverable in place: drag the ribbon, tap a chart, one-line hint under charts |
| **Pareto Principle** | Most screen space went to historical charts few people need daily | Med | Now and Daylight come first; history is last |
| **Parkinson's Law** | n/a | — | Sun math is computed on device, so the year view is instant |
| **Peak-End Rule** | Session ended on a dense table | Low | The "Play the year" daylight animation is the memorable peak; the page ends on a clean monthly chart |
| **Postel's Law** | One failed fetch threw away the whole page | High | Each file fails independently; the yearly chart hides itself if its data is missing; a toast warns when the forecast is stale instead of silently showing old data |
| **Selective Attention** | Everything had the same visual weight | Med | One very large number (temperature); everything else is secondary |
| **Serial Position Effect** | Most important info (current temp) sat mid-card under a header and icon | Med | Current conditions first; compare and trends at the end where they're easy to find again |
| **Tesler's Law** | User had to read 24 precip rows to know when rain arrives | Med | A plain-language summary does it for them: "Rain likely around 8p." |
| **Von Restorff Effect** | Nothing stood out | Low | The current hour, today's range dot and the sun glow are the only bright accents; Play button is the only warm-filled button |
| **Working Memory** | Comparing cities meant remembering numbers across two columns or tabs | Med | Head-to-head card puts both values on one line; daylight readout shows the other city's day length inline |
| **Zeigarnik Effect** | n/a | Low | Welcome progress dots show the remaining steps, and the Share button pulses with a one-time tip until it's used or dismissed |

## Accessibility and platform checks

- `prefers-reduced-motion`: every animation and transition is disabled; the year playback steps a week at a time instead of animating.
- Keyboard: skip link, visible focus rings, arrow keys on the city switch and on every chart, a real `<input type="range">` for the day of year.
- Screen readers: SVG icons carry the condition name; the sun path has a generated description; the readout is a polite live region.
- Contrast: body text on cards is at least 4.5:1 against the darkest and lightest sky states.
- Safe areas: bottom nav respects the iPhone home indicator.

## Left for the scoreboard work

The layout reserves `#scoreboard` (hidden) above Head to head, and the matchup is driven by one `MATCHUP` list in `js/app.js`, so a city picker or a shared matchup only has to change that list and supply data.
