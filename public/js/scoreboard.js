/*
 * City matchup scoreboard.
 *
 * Two cities face off every day on sunshine, comfort, dry skies and calm
 * winds. The score is computed in the browser from Open-Meteo's free public
 * weather data, so it needs no server and no database: a matchup is fully
 * described by its two cities and its start date, and all of that lives in
 * the share link. Anyone who opens the same link sees the same score on any
 * device.
 *
 * localStorage only remembers the last matchup you viewed on this device, as
 * a convenience. The link is the source of truth.
 */
(function () {
    'use strict';

    // ------------------------------------------------------------------
    // Config
    // ------------------------------------------------------------------

    const DEFAULT_MATCHUP = {
        a: { name: 'Oneonta, NY', lat: 42.4534, lon: -75.0510 },
        b: { name: 'Greenville, SC', lat: 34.8526, lon: -82.3940 },
        since: '2025-12-01',
    };
    const IDEAL_FEELS_LIKE_F = 70;
    const PROVISIONAL_DAYS = 7;          // recent days can still be revised by the data provider
    const MAX_HISTORY_DAYS = 2 * 366;    // keep requests light
    const CATEGORIES = {
        sun:     { label: 'Sunshine',   icon: '☀️', better: 'higher', tieWithin: 0.5 },
        comfort: { label: 'Comfort',    icon: '🌡️', better: 'lower',  tieWithin: 2 },
        dry:     { label: 'Dry skies',  icon: '🌂', better: 'lower',  tieWithin: 0.02 },
        calm:    { label: 'Calm winds', icon: '🍃', better: 'lower',  tieWithin: 2 },
    };
    const PERIODS = [
        { key: 'season', label: 'Season' },
        { key: 'month', label: 'Month' },
        { key: 'last30', label: '30 days' },
        { key: 'all', label: 'All' },
    ];
    const DAILY_VARS = 'sunshine_duration,precipitation_sum,wind_speed_10m_max,apparent_temperature_max,temperature_2m_max,temperature_2m_min';
    const UNITS = 'temperature_unit=fahrenheit&precipitation_unit=inch&wind_speed_unit=mph&timezone=auto';
    const STORE = { matchup: 'scoreboard.matchup', period: 'scoreboard.period' };

    // ------------------------------------------------------------------
    // Small helpers
    // ------------------------------------------------------------------

    const store = {
        get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
        set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
    };

    const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const parseIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
    const addDays = (s, n) => { const d = parseIso(s); d.setDate(d.getDate() + n); return isoDate(d); };
    const daysBetween = (a, b) => Math.round((parseIso(b) - parseIso(a)) / 86400000);
    const shortName = c => c.name.split(',')[0];
    const round = (v, p) => Math.round(v * 10 ** p) / 10 ** p;

    function el(tag, attrs = {}, children = []) {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) {
            if (v == null || v === false) continue;
            if (k === 'class') node.className = v;
            else if (k === 'text') node.textContent = v;
            else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
            else node.setAttribute(k, v === true ? '' : v);
        }
        for (const c of [].concat(children)) {
            if (c == null || c === false) continue;
            node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
        }
        return node;
    }

    function fmtDate(iso, opts = { weekday: 'short', month: 'short', day: 'numeric' }) {
        return parseIso(iso).toLocaleDateString('en-US', opts);
    }

    // ------------------------------------------------------------------
    // Matchup <-> URL
    // ------------------------------------------------------------------

    function encodeCity(c) { return `${c.name}|${round(c.lat, 4)}|${round(c.lon, 4)}`; }
    function decodeCity(s) {
        if (!s) return null;
        const [name, lat, lon] = s.split('|');
        const la = Number(lat), lo = Number(lon);
        if (!name || !Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
        return { name: name.slice(0, 80), lat: la, lon: lo };
    }
    function validSince(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(parseIso(s).getTime()); }

    function matchupFromParams(params) {
        const a = decodeCity(params.get('a')), b = decodeCity(params.get('b'));
        const since = params.get('since');
        if (!a || !b || !validSince(since)) return null;
        return { a, b, since };
    }

    function shareUrl(m) {
        const url = new URL(window.location.href);
        url.search = '';
        url.hash = 'scoreboard';
        url.searchParams.set('a', encodeCity(m.a));
        url.searchParams.set('b', encodeCity(m.b));
        url.searchParams.set('since', m.since);
        return url.toString();
    }

    function initialMatchup() {
        const fromUrl = matchupFromParams(new URLSearchParams(window.location.search));
        if (fromUrl) return { matchup: fromUrl, fromLink: true };
        try {
            const saved = matchupFromParams(new URLSearchParams(store.get(STORE.matchup) || ''));
            if (saved) return { matchup: saved, fromLink: false };
        } catch (e) { /* ignore */ }
        return { matchup: DEFAULT_MATCHUP, fromLink: false };
    }

    function remember(m) {
        const p = new URLSearchParams({ a: encodeCity(m.a), b: encodeCity(m.b), since: m.since });
        store.set(STORE.matchup, p.toString());
    }

    function sameMatchup(x, y) {
        return encodeCity(x.a) === encodeCity(y.a) && encodeCity(x.b) === encodeCity(y.b) && x.since === y.since;
    }

    // ------------------------------------------------------------------
    // Data: Open-Meteo archive for history, forecast API for the last few days
    // ------------------------------------------------------------------

    async function getJson(url) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
    }

    function dailyRows(payload) {
        const out = {};
        const d = payload && payload.daily;
        if (!d || !d.time) return out;
        d.time.forEach((day, i) => {
            const row = {
                sun_hours: d.sunshine_duration?.[i],
                precip_in: d.precipitation_sum?.[i],
                wind_max_mph: d.wind_speed_10m_max?.[i],
                feels_max_f: d.apparent_temperature_max?.[i],
                high_f: d.temperature_2m_max?.[i],
                low_f: d.temperature_2m_min?.[i],
            };
            if (Object.values(row).some(v => v == null)) return;
            row.sun_hours = round(row.sun_hours / 3600, 2);
            out[day] = row;
        });
        return out;
    }

    async function fetchCity(city, since) {
        const loc = `latitude=${city.lat}&longitude=${city.lon}`;
        const recent = await getJson(`https://api.open-meteo.com/v1/forecast?${loc}&daily=${DAILY_VARS}&${UNITS}&past_days=14&forecast_days=1`);
        // "Today" in the city's own timezone; only finished days are scored.
        const offset = (recent.utc_offset_seconds || 0) * 1000;
        const today = new Date(Date.now() + offset).toISOString().slice(0, 10);
        const end = addDays(today, -1);
        let archived = {};
        if (since <= end) {
            try {
                archived = dailyRows(await getJson(`https://archive-api.open-meteo.com/v1/archive?${loc}&daily=${DAILY_VARS}&${UNITS}&start_date=${since}&end_date=${end}`));
            } catch (e) {
                console.warn('Archive unavailable, using recent data only:', e);
            }
        }
        // Archive (reanalysis) is the settled record; the forecast feed fills
        // the days the archive hasn't caught up on yet.
        const merged = { ...dailyRows(recent), ...archived };
        for (const day of Object.keys(merged)) {
            if (day < since || day >= today) delete merged[day];
        }
        return { days: merged, today };
    }

    // ------------------------------------------------------------------
    // Scoring
    // ------------------------------------------------------------------

    function categoryValue(cat, m) {
        switch (cat) {
            case 'sun': return m.sun_hours;
            case 'comfort': return round(Math.abs(m.feels_max_f - IDEAL_FEELS_LIKE_F), 1);
            case 'dry': return m.precip_in;
            case 'calm': return m.wind_max_mph;
        }
        throw new Error(cat);
    }

    function scoreDay(date, ma, mb) {
        const categories = {};
        const points = { a: 0, b: 0 };
        for (const [cat, rule] of Object.entries(CATEGORIES)) {
            const va = categoryValue(cat, ma), vb = categoryValue(cat, mb);
            let winner = 'tie';
            if (Math.abs(va - vb) > rule.tieWithin + 1e-9) {
                winner = (va > vb) === (rule.better === 'higher') ? 'a' : 'b';
                points[winner] += 1;
            }
            categories[cat] = { winner, a: va, b: vb };
        }
        const winner = points.a > points.b ? 'a' : points.b > points.a ? 'b' : 'tie';
        return { date, winner, points, categories, metrics: { a: ma, b: mb } };
    }

    function record(days) {
        const r = { a: 0, b: 0, tie: 0 };
        days.forEach(d => { r[d.winner] += 1; });
        return r;
    }

    function seasonOf(iso) {
        const d = parseIso(iso), m = d.getMonth() + 1, y = d.getFullYear();
        if (m === 12 || m <= 2) {
            const sy = m === 12 ? y : y - 1;
            return { key: `winter-${sy}`, label: `Winter ${sy}–${String(sy + 1).slice(2)}` };
        }
        const name = m <= 5 ? 'Spring' : m <= 8 ? 'Summer' : 'Fall';
        return { key: `${name}-${y}`, label: `${name} ${y}` };
    }

    function streaks(days) {
        const longest = { a: { length: 0 }, b: { length: 0 } };
        let cur = { city: null, length: 0, start: null };
        for (const d of days) {
            if (d.winner === 'tie') { cur = { city: null, length: 0, start: null }; continue; }
            cur = d.winner === cur.city ? { ...cur, length: cur.length + 1 } : { city: d.winner, length: 1, start: d.date };
            if (cur.length > longest[d.winner].length) longest[d.winner] = { length: cur.length, start: cur.start, end: d.date };
        }
        return { current: cur, longest };
    }

    function summarize(days) {
        const last = days[days.length - 1].date;
        const month = last.slice(0, 7);
        const season = seasonOf(last);
        const months = {};
        days.forEach(d => { (months[d.date.slice(0, 7)] = months[d.date.slice(0, 7)] || []).push(d); });
        const categories = {};
        for (const cat of Object.keys(CATEGORIES)) {
            categories[cat] = { a: 0, b: 0, tie: 0 };
            days.forEach(d => { categories[cat][d.categories[cat].winner] += 1; });
        }
        const cutoff30 = addDays(last, -29);
        return {
            first: days[0].date,
            last,
            played: days.length,
            periods: {
                season: { label: season.label, ...record(days.filter(d => seasonOf(d.date).key === season.key)) },
                month: { label: fmtDate(last, { month: 'long', year: 'numeric' }), ...record(months[month]) },
                last30: { label: 'Last 30 days', ...record(days.filter(d => d.date >= cutoff30)) },
                all: { label: `Since ${fmtDate(days[0].date, { month: 'short', day: 'numeric', year: 'numeric' })}`, ...record(days) },
            },
            categories,
            months: Object.keys(months).sort().reverse().map(k => ({
                label: fmtDate(`${k}-01`, { month: 'short', year: 'numeric' }), ...record(months[k]),
            })),
            ...streaks(days),
        };
    }

    async function computeMatchup(m) {
        const [ra, rb] = await Promise.all([fetchCity(m.a, m.since), fetchCity(m.b, m.since)]);
        // Use the earlier of the two local "todays" so both cities have finished the day.
        const today = ra.today < rb.today ? ra.today : rb.today;
        const dates = Object.keys(ra.days).filter(d => d in rb.days && d < today).sort();
        const days = dates.map(d => ({
            ...scoreDay(d, ra.days[d], rb.days[d]),
            provisional: daysBetween(d, today) <= PROVISIONAL_DAYS,
        }));
        return { days, summary: days.length ? summarize(days) : null };
    }

    // ------------------------------------------------------------------
    // Rendering
    // ------------------------------------------------------------------

    const state = { matchup: null, result: null, period: store.get(STORE.period) || 'season', editing: false, loading: false, error: null };
    // Mount point: #scoreboard-root (classic layout) or the redesign's reserved
    // <section id="scoreboard" hidden> slot.
    const root = () => document.getElementById('scoreboard-root') ||
        document.querySelector('section#scoreboard');

    function splitBar(a, b, tie) {
        return el('div', { class: 'sb-split', role: 'img', 'aria-label': `${a} to ${b}, ${tie} tied` }, [
            a ? el('span', { class: 'sb-split-a', style: `flex-grow:${a}` }) : null,
            tie ? el('span', { class: 'sb-split-t', style: `flex-grow:${tie}` }) : null,
            b ? el('span', { class: 'sb-split-b', style: `flex-grow:${b}` }) : null,
        ]);
    }

    function renderMatchupBar() {
        const m = state.matchup;
        return el('div', { class: 'sb-matchup' }, [
            el('div', { class: 'sb-matchup-names' }, [
                el('span', { class: 'sb-a-text', text: m.a.name }),
                el('span', { class: 'sb-vs-word', text: 'vs' }),
                el('span', { class: 'sb-b-text', text: m.b.name }),
            ]),
            el('div', { class: 'sb-actions' }, [
                el('button', { type: 'button', class: 'sb-btn', 'aria-expanded': String(state.editing),
                    onclick: () => { state.editing = !state.editing; state.draft = null; render(); }, text: state.editing ? 'Cancel' : 'Change cities' }),
                el('button', { type: 'button', class: 'sb-btn sb-btn-primary', onclick: share, text: 'Share' }),
            ]),
        ]);
    }

    function renderHeadline(s) {
        const periodKey = s.periods[state.period] ? state.period : 'season';
        const r = s.periods[periodKey];
        const m = state.matchup;
        const leader = r.a === r.b ? null : r.a > r.b ? 'a' : 'b';
        const side = k => el('div', { class: `sb-side sb-side-${k}${leader === k ? ' leading' : ''}` }, [
            el('div', { class: 'sb-city', text: shortName(m[k]) }),
            el('div', { class: 'sb-big', text: String(r[k]) }),
        ]);
        return el('section', { class: 'sb-card sb-headline' }, [
            el('div', { class: 'sb-periods', role: 'group', 'aria-label': 'Time period' }, PERIODS.map(p =>
                el('button', { type: 'button', class: `sb-period${p.key === periodKey ? ' active' : ''}`,
                    'aria-pressed': String(p.key === periodKey), text: p.label,
                    onclick: () => { state.period = p.key; store.set(STORE.period, p.key); render(); } }))),
            el('div', { class: 'sb-period-label', text: r.label }),
            el('div', { class: 'sb-score' }, [
                side('a'),
                el('div', { class: 'sb-vs' }, [el('span', { text: '–' }), el('small', { text: r.tie ? `${r.tie} tied` : '' })]),
                side('b'),
            ]),
            splitBar(r.a, r.b, r.tie),
            renderStreak(s),
        ]);
    }

    function renderStreak(s) {
        const c = s.current;
        if (!c.city) return el('p', { class: 'sb-streak', text: 'Yesterday was a tie, so nobody is on a streak.' });
        const name = shortName(state.matchup[c.city]);
        const best = s.longest[c.city];
        const isBest = c.length > 2 && best.length === c.length && best.end === s.last;
        const text = c.length === 1 ? `${name} took the latest day.`
            : `${name} has won ${c.length} days in a row${isBest ? ', its best run yet' : ''}.`;
        return el('p', { class: `sb-streak sb-${c.city}-text`, text: `🔥 ${text}` });
    }

    function fmtVal(cat, v) {
        if (cat === 'sun') return `${v.toFixed(1)} h`;
        if (cat === 'comfort') return `${Math.round(v)}° off`;
        if (cat === 'dry') return `${v.toFixed(2)} in`;
        return `${Math.round(v)} mph`;
    }

    function renderDay(day) {
        const m = state.matchup;
        const hi = Math.max(day.points.a, day.points.b), lo = Math.min(day.points.a, day.points.b);
        const result = day.winner === 'tie' ? `Tie ${hi}–${lo}` : `${shortName(m[day.winner])} ${hi}–${lo}`;
        const rows = Object.entries(CATEGORIES).map(([k, rule]) => {
            const c = day.categories[k];
            return el('tr', {}, [
                el('td', { class: c.winner === 'a' ? 'win' : null, text: fmtVal(k, c.a) }),
                el('th', { scope: 'row', text: `${rule.icon} ${rule.label}` }),
                el('td', { class: c.winner === 'b' ? 'win' : null, text: fmtVal(k, c.b) }),
            ]);
        });
        const t = day.metrics;
        rows.push(el('tr', { class: 'sb-temps' }, [
            el('td', { text: `${Math.round(t.a.high_f)}° / ${Math.round(t.a.low_f)}°` }),
            el('th', { scope: 'row', text: 'High / low' }),
            el('td', { text: `${Math.round(t.b.high_f)}° / ${Math.round(t.b.low_f)}°` }),
        ]));
        return el('details', { class: 'sb-day' }, [
            el('summary', {}, [
                el('span', { class: `sb-dot sb-dot-${day.winner}`, 'aria-hidden': 'true' }),
                el('span', { class: 'sb-day-date', text: fmtDate(day.date) }),
                el('span', { class: 'sb-day-result', text: result }),
                day.provisional ? el('span', { class: 'sb-prov', text: 'may change', title: 'Recent weather data can still be revised' }) : null,
            ]),
            el('table', { class: 'sb-day-table' }, [
                el('thead', {}, el('tr', {}, [
                    el('th', { scope: 'col', text: shortName(m.a) }), el('th', { scope: 'col' }),
                    el('th', { scope: 'col', text: shortName(m.b) })])),
                el('tbody', {}, rows),
            ]),
        ]);
    }

    function renderRecent(days) {
        const m = state.matchup;
        return el('section', { class: 'sb-card' }, [
            el('h3', { text: 'Last 30 days' }),
            el('div', { class: 'sb-strip', 'aria-hidden': 'true' }, days.slice(-30).map(d =>
                el('span', { class: `sb-dot sb-dot-${d.winner}`, title: `${fmtDate(d.date)}: ${d.winner === 'tie' ? 'Tie' : shortName(m[d.winner])}` }))),
            el('div', { class: 'sb-legend' }, [
                el('span', {}, [el('span', { class: 'sb-dot sb-dot-a' }), ` ${shortName(m.a)}`]),
                el('span', {}, [el('span', { class: 'sb-dot sb-dot-b' }), ` ${shortName(m.b)}`]),
                el('span', {}, [el('span', { class: 'sb-dot sb-dot-tie' }), ' Tie']),
            ]),
            el('div', { class: 'sb-days' }, days.slice(-14).reverse().map(renderDay)),
        ]);
    }

    function renderCategories(s) {
        const m = state.matchup;
        return el('section', { class: 'sb-card' }, [
            el('h3', { text: 'Category wins' }),
            el('ul', { class: 'sb-cats' }, Object.entries(CATEGORIES).map(([k, rule]) => {
                const t = s.categories[k];
                return el('li', {}, [
                    el('div', { class: 'sb-cat-row' }, [
                        el('span', { class: 'sb-cat-num sb-a-text', text: String(t.a), 'aria-label': `${shortName(m.a)} ${t.a}` }),
                        el('span', { class: 'sb-cat-name', text: `${rule.icon} ${rule.label}` }),
                        el('span', { class: 'sb-cat-num sb-b-text', text: String(t.b), 'aria-label': `${shortName(m.b)} ${t.b}` }),
                    ]),
                    splitBar(t.a, t.b, t.tie),
                ]);
            })),
        ]);
    }

    function renderHistory(s) {
        const m = state.matchup;
        const best = s.longest;
        const plural = n => `${n} day${n === 1 ? '' : 's'}`;
        return el('section', { class: 'sb-card' }, [
            el('h3', { text: 'By month' }),
            el('ul', { class: 'sb-hist' }, s.months.map(mo => el('li', {}, [
                el('span', { class: 'sb-hist-label', text: mo.label }),
                el('span', { class: 'sb-hist-rec', text: `${mo.a}–${mo.b}${mo.tie ? ` (${mo.tie} tied)` : ''}` }),
                splitBar(mo.a, mo.b, mo.tie),
            ]))),
            el('p', { class: 'sb-note', text:
                `Longest streaks: ${shortName(m.a)} ${plural(best.a.length)}, ${shortName(m.b)} ${plural(best.b.length)}. ` +
                `${s.played} days played.` }),
        ]);
    }

    function renderRules() {
        return el('details', { class: 'sb-card sb-rules' }, [
            el('summary', { text: 'How scoring works' }),
            el('p', { text: 'Every finished day, the two cities face off in four categories. Whoever wins more categories takes the day.' }),
            el('ul', {}, Object.values({
                sun: '☀️ Sunshine: more hours of sun wins.',
                comfort: `🌡️ Comfort: the day's peak "feels like" temperature closest to ${IDEAL_FEELS_LIKE_F}°F wins.`,
                dry: '🌂 Dry skies: less rain or snow wins.',
                calm: '🍃 Calm winds: the lower peak wind wins.',
            }).map(t => el('li', { text: t }))),
            el('p', { text: `Close calls count as a tie in that category. Days from the last week are marked "may change" until the weather record settles.` }),
            el('p', { text: 'The score comes from public weather data, not from anyone\'s device, so everyone with the same link sees the same score.' }),
        ]);
    }

    // ---- City picker ----

    function cityLabel(r) {
        const region = r.country_code === 'US' ? (US_STATES[r.admin1] || r.admin1) : (r.admin1 || r.country);
        return region ? `${r.name}, ${region}` : r.name;
    }

    function cityField(key, labelText) {
        const current = state.draft[key];
        const id = `sb-city-${key}`;
        const list = el('ul', { class: 'sb-results', role: 'listbox', id: `${id}-list` });
        let timer = null, seq = 0;
        const input = el('input', {
            id, type: 'search', autocomplete: 'off', enterkeyhint: 'search', placeholder: 'Search a city or town',
            value: current ? current.name : '', 'aria-controls': `${id}-list`,
            oninput: e => {
                clearTimeout(timer);
                const q = e.target.value.trim();
                state.draft[key] = null;
                if (q.length < 2) { list.replaceChildren(); return; }
                timer = setTimeout(async () => {
                    const mine = ++seq;
                    try {
                        const data = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en&format=json`);
                        if (mine !== seq) return;
                        const results = data.results || [];
                        list.replaceChildren(...(results.length ? results.map(r => el('li', {}, el('button', {
                            type: 'button', role: 'option', class: 'sb-result',
                            onclick: () => {
                                state.draft[key] = { name: cityLabel(r), lat: round(r.latitude, 4), lon: round(r.longitude, 4) };
                                input.value = state.draft[key].name;
                                list.replaceChildren();
                                updateSave();
                            },
                        }, [el('strong', { text: r.name }), el('span', { text: [r.admin1, r.country].filter(Boolean).join(', ') })])))
                            : [el('li', { class: 'sb-result-empty', text: 'No matches' })]));
                    } catch (err) {
                        list.replaceChildren(el('li', { class: 'sb-result-empty', text: 'Search is unavailable right now' }));
                    }
                }, 250);
                updateSave();
            },
        });
        return el('div', { class: 'sb-field' }, [el('label', { for: id, text: labelText }), input, list]);
    }

    let updateSave = () => {};

    function renderEditor() {
        const today = isoDate(new Date());
        state.draft = state.draft || { a: state.matchup.a, b: state.matchup.b, since: state.matchup.since };
        const save = el('button', { type: 'submit', class: 'sb-btn sb-btn-primary', text: 'Start matchup' });
        updateSave = () => { save.disabled = !(state.draft.a && state.draft.b); };
        updateSave();
        const sinceInput = el('input', {
            id: 'sb-since', type: 'date', value: state.draft.since, max: addDays(today, -1),
            min: addDays(today, -MAX_HISTORY_DAYS),
            onchange: e => { if (validSince(e.target.value)) state.draft.since = e.target.value; },
        });
        return el('form', { class: 'sb-card sb-editor', onsubmit: e => {
            e.preventDefault();
            if (!state.draft.a || !state.draft.b) return;
            const { a, b } = state.draft;
            const oldest = addDays(today, -MAX_HISTORY_DAYS);
            const since = state.draft.since < oldest ? oldest : state.draft.since;
            state.editing = false;
            state.draft = null;
            setMatchup({ a, b, since });
        } }, [
            el('h3', { text: 'Pick two places' }),
            cityField('a', 'Your city'),
            cityField('b', 'Their city'),
            el('div', { class: 'sb-field' }, [el('label', { for: 'sb-since', text: 'Count wins starting' }), sinceInput]),
            el('p', { class: 'sb-note', text: 'Everyone you share the link with sees the same score, counted from this date.' }),
            save,
        ]);
    }

    function share() {
        const url = shareUrl(state.matchup);
        const m = state.matchup;
        const title = `${shortName(m.a)} vs ${shortName(m.b)} weather matchup`;
        if (navigator.share) {
            navigator.share({ title, text: title, url }).catch(() => {});
            return;
        }
        const done = () => toast('Link copied. Send it to anyone who should see this score.');
        if (navigator.clipboard && window.isSecureContext) {
            navigator.clipboard.writeText(url).then(done, () => window.prompt('Copy this link:', url));
        } else {
            window.prompt('Copy this link:', url);
        }
    }

    function toast(text) {
        const t = el('div', { class: 'sb-toast', role: 'status', text });
        document.body.appendChild(t);
        setTimeout(() => t.classList.add('out'), 2600);
        setTimeout(() => t.remove(), 3000);
    }

    function render() {
        const host = root();
        if (!host) return;
        const parts = [renderMatchupBar()];
        if (state.editing) parts.push(renderEditor());
        if (state.loading) {
            parts.push(el('div', { class: 'sb-card sb-loading', 'aria-busy': 'true' }, [
                el('div', { class: 'sb-skel sb-skel-lg' }), el('div', { class: 'sb-skel' }), el('div', { class: 'sb-skel' }),
                el('span', { class: 'sb-sr', text: 'Loading scoreboard' }),
            ]));
        } else if (state.error) {
            parts.push(el('div', { class: 'sb-card sb-empty' }, [
                el('p', { text: 'Couldn\'t load the weather data for this matchup.' }),
                el('button', { type: 'button', class: 'sb-btn', text: 'Try again', onclick: () => setMatchup(state.matchup, true) }),
            ]));
        } else if (!state.result || !state.result.summary) {
            parts.push(el('p', { class: 'sb-card sb-empty', text: 'No finished days yet. The first result shows up tomorrow.' }));
        } else {
            const s = state.result.summary;
            parts.push(renderHeadline(s), renderRecent(state.result.days), renderCategories(s), renderHistory(s));
        }
        parts.push(renderRules());
        host.replaceChildren(...parts);
    }

    async function setMatchup(m, force) {
        const changed = !state.matchup || !sameMatchup(m, state.matchup);
        state.matchup = m;
        remember(m);
        if (changed || force) {
            // Keep the address bar in sync so the current URL is always shareable.
            const params = new URLSearchParams(window.location.search);
            if (params.has('a') || changed) history.replaceState(null, '', shareUrl(m));
        }
        state.loading = true;
        state.error = null;
        render();
        try {
            state.result = await computeMatchup(m);
        } catch (e) {
            console.warn('Scoreboard failed:', e);
            state.error = e;
        }
        state.loading = false;
        render();
    }

    const US_STATES = { Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', 'District of Columbia': 'DC' };

    // Open the scoreboard tab without depending on app.js, which wires its
    // tab clicks only after its own data loads.
    function showTab() {
        const tab = document.querySelector('.tab-btn[data-tab="scoreboard"]');
        const panel = document.getElementById('scoreboard');
        if (!tab || !panel) return;
        document.querySelectorAll('.tab-content').forEach(t => t.classList.toggle('active', t === panel));
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b === tab));
    }

    function init() {
        if (!root()) return;
        const tabBtn = document.querySelector('.tab-btn[data-tab="scoreboard"]');
        if (tabBtn) tabBtn.addEventListener('click', showTab);
        root().hidden = false;
        const { matchup, fromLink } = initialMatchup();
        if (fromLink || window.location.hash === '#scoreboard') {
            showTab();
            setTimeout(() => root().scrollIntoView({ block: 'start' }), 50);
        }
        setMatchup(matchup);
    }

    // Exposed for tests and for the redesign to mount/restyle as needed.
    window.Scoreboard = { init, computeMatchup, scoreDay, summarize, shareUrl, matchupFromParams };
    // The redesigned top bar's Share button calls these when present.
    window.TwoSkies = Object.assign(window.TwoSkies || {}, {
        share,
        getShareUrl: () => shareUrl(state.matchup || initialMatchup().matchup),
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
