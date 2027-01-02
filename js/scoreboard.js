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
 * app.js owns which matchup is active (window.TwoSkies.getMatchup/setMatchup
 * and the 'twoskies:matchup' event); this module scores it, renders it, and
 * builds the share link.
 */
(function () {
    'use strict';

    // ------------------------------------------------------------------
    // Config
    // ------------------------------------------------------------------

    const IDEAL_FEELS_LIKE_F = 70;
    const PROVISIONAL_DAYS = 7;          // recent days can still be revised by the data provider
    const DEFAULT_HISTORY_DAYS = 365;    // a new matchup starts with a year of results
    const CATEGORIES = {
        sun:     { label: 'Sunshine',   icon: 'sun', better: 'higher', tieWithin: 0.5 },
        comfort: { label: 'Comfort',    icon: 'comfort', better: 'lower',  tieWithin: 2 },
        dry:     { label: 'Dry skies',  icon: 'dry', better: 'lower',  tieWithin: 0.02 },
        calm:    { label: 'Calm winds', icon: 'calm', better: 'lower',  tieWithin: 2 },
    };
    const PERIODS = [
        { key: 'season', label: 'Season' },
        { key: 'month', label: 'Month' },
        { key: 'last30', label: '30 days' },
        { key: 'all', label: 'All' },
    ];
    const DAILY_VARS = 'sunshine_duration,precipitation_sum,wind_speed_10m_max,apparent_temperature_max,temperature_2m_max,temperature_2m_min';
    const UNITS = 'temperature_unit=fahrenheit&precipitation_unit=inch&wind_speed_unit=mph&timezone=auto';
    const STORE = { period: 'scoreboard.period' };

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

    // Line icons in the app's own stroke style (replaces platform emoji).
    const ICON_PATHS = {
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
        comfort: '<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0z"/><path d="M12 17.5V11"/>',
        dry: '<path d="M3 12a9 9 0 0 1 18 0z"/><path d="M12 12v6.5a2 2 0 0 1-4 0"/>',
        calm: '<path d="M3 8h10a3 3 0 1 0-3-3"/><path d="M3 12h15a3 3 0 1 1-3 3"/><path d="M3 16h6"/>',
    };
    function icon(name) {
        const span = document.createElement('span');
        span.className = 'sb-icon';
        span.setAttribute('aria-hidden', 'true');
        span.innerHTML = `<svg viewBox="0 0 24 24">${ICON_PATHS[name]}</svg>`;
        return span;
    }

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

    // app.js owns the matchup (URL, then saved, then none) and exposes it on
    // window.TwoSkies. Fall back to reading the link directly if it doesn't.
    function currentMatchup() {
        const T = window.TwoSkies;
        if (T && typeof T.getMatchup === 'function') return T.getMatchup();
        return matchupFromParams(new URLSearchParams(window.location.search));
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

    const state = { matchup: null, result: null, period: store.get(STORE.period) || 'season', loading: false, error: null };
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
                typeof (window.TwoSkies || {}).changeCities === 'function'
                    ? el('button', { type: 'button', class: 'sb-btn', text: 'Change places', onclick: () => window.TwoSkies.changeCities() })
                    : null,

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
                el('th', { scope: 'row' }, [icon(rule.icon), rule.label]),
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

    const DAYS_SHOWN = 7;
    function renderDayList(days) {
        const recent = days.slice(-30).reverse();
        const list = el('div', { class: 'sb-days', id: 'sb-days' }, recent.slice(0, DAYS_SHOWN).map(renderDay));
        if (recent.length <= DAYS_SHOWN) return list;
        let shown = DAYS_SHOWN;
        const more = el('button', { type: 'button', class: 'sb-btn sb-more', 'aria-controls': 'sb-days', text: 'Show more',
            onclick: () => {
                const next = recent.slice(shown, shown + DAYS_SHOWN);
                next.forEach(d => list.appendChild(renderDay(d)));
                shown += next.length;
                if (shown >= recent.length) more.remove();
            } });
        return el('div', {}, [list, more]);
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
            renderDayList(days),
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
                        el('span', { class: 'sb-cat-name' }, [icon(rule.icon), rule.label]),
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
            el('ul', { class: 'sb-rule-list' }, Object.entries({
                sun: 'Sunshine: more hours of sun wins.',
                comfort: `Comfort: the day's peak "feels like" temperature closest to ${IDEAL_FEELS_LIKE_F}°F wins.`,
                dry: 'Dry skies: less rain or snow wins.',
                calm: 'Calm winds: the lower peak wind wins.',
            }).map(([k, t]) => el('li', {}, [icon(k), t]))),
            el('p', { text: `Close calls count as a tie in that category. Days from the last week are marked "may change" until the weather record settles.` }),
            el('p', { text: 'The score comes from public weather data, not from anyone\'s device, so everyone with the same link sees the same score.' }),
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
        if (state.loading) {
            parts.push(el('div', { class: 'sb-card sb-loading', 'aria-busy': 'true' }, [
                el('div', { class: 'sb-skel sb-skel-lg' }), el('div', { class: 'sb-skel' }), el('div', { class: 'sb-skel' }),
                el('span', { class: 'sb-sr', text: 'Loading scoreboard' }),
            ]));
        } else if (state.error) {
            parts.push(el('div', { class: 'sb-card sb-empty' }, [
                el('p', { text: 'Couldn\'t load the weather data for this matchup.' }),
                el('button', { type: 'button', class: 'sb-btn', text: 'Try again', onclick: () => load(state.matchup, true) }),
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

    async function load(m, force) {
        const host = root();
        if (!host) return;
        if (!m) { state.matchup = null; host.hidden = true; return; }
        if (!force && state.matchup && sameMatchup(m, state.matchup) && (state.result || state.loading)) return;
        state.matchup = m;
        host.hidden = false;
        state.loading = true;
        state.error = null;
        render();
        const mine = m;
        try {
            const result = await computeMatchup(m);
            if (state.matchup !== mine) return; // a newer matchup took over
            state.result = result;
        } catch (e) {
            if (state.matchup !== mine) return;
            console.warn('Scoreboard failed:', e);
            state.error = e;
        }
        state.loading = false;
        render();
    }

    function init() {
        if (!root()) return;
        document.addEventListener('twoskies:matchup', e => load(e.detail || currentMatchup()));
        load(currentMatchup());
        if (window.location.hash === '#scoreboard' && state.matchup) {
            setTimeout(() => root().scrollIntoView({ block: 'start' }), 50);
        }
    }

    // Exposed for tests and for the redesign to mount/restyle as needed.
    window.Scoreboard = { init, load, computeMatchup, scoreDay, summarize, shareUrl, matchupFromParams };
    // The redesigned top bar's Share button calls these when present.
    window.TwoSkies = Object.assign(window.TwoSkies || {}, {
        share,
        getShareUrl: () => { const m = state.matchup || currentMatchup(); return m ? shareUrl(m) : window.location.href; },
        // Start date for a brand-new matchup: a year back, so it opens with a
        // full season of results instead of an empty board.
        defaultSince: () => addDays(isoDate(new Date()), -DEFAULT_HISTORY_DAYS),
    });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
