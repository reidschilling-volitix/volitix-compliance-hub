const CARD = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const card = (d) => CARD[Math.round((((d % 360) + 360) % 360) / 45) % 8];
const r1 = (n) => Math.round(n * 10) / 10;
const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;

// Unit-vector mean so 355° and 5° give 0°, not 180°.
const circMean = (degs) => {
  const x = degs.reduce((s, d) => s + Math.cos((d * Math.PI) / 180), 0);
  const y = degs.reduce((s, d) => s + Math.sin((d * Math.PI) / 180), 0);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
};

const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };

export const wxKey = (w) => `${w.windSpeed}|${w.temp}|${w.humidity}`;

// One-line summary with ranges; falls back to plain averages once the numbers were hand-edited.
export const wxSummary = (w) => {
  const has = (v) => v !== undefined && v !== null && v !== '';
  const ranged = w.wxKey && w.wxKey === wxKey(w) && w.windSpeedText && w.tempText && w.humidityText;
  const spread = ranged && String(w.windSpeedText).includes('–');
  return [
    has(w.windSpeed) ? `Wind ${ranged ? w.windSpeedText : w.windSpeed} mph ${(ranged && w.windDirectionText) || w.windDirection || ''}${spread ? ` (avg ${w.windSpeed}${has(w.windMax) ? `, peak ${w.windMax}` : ''})` : ''}`.trim() : null,
    has(w.temp) ? (ranged ? w.tempText : `${w.temp}°${w.tempUnit || 'F'}`) : null,
    has(w.humidity) ? (ranged ? w.humidityText : `${w.humidity}% RH`) : null,
    has(w.windGust) ? `Peak forecast gust ${w.windGust} mph` : null,
    has(w.windGustOnSite) ? `Gust ${w.windGustOnSite} mph (on-site)` : null,
  ].filter(Boolean).join(' · ');
};

// Open-Meteo is queried with timezone=auto, so hourly stamps are field-local and match the log's local times directly (no UTC conversion needed).
export const fetchWeatherWindow = async ({ lat, lon }, date, start, end) => {
  const sMin = toMin(start);
  let eMin = end ? toMin(end) : sMin;
  if (eMin < sMin) eMin += 1440;
  const h0 = Math.floor(sMin / 60);
  let h1 = Math.floor(eMin / 60);
  // Hourly data sits on the hour, so include the next hour when the job ran well into this one.
  if (eMin % 60 > 20 || (h1 === h0 && eMin - sMin > 15)) h1 += 1;

  const endDate = addDays(date, Math.floor(h1 / 24));
  const ageDays = (Date.now() - Date.parse(`${date}T00:00:00Z`)) / 864e5;
  const base = ageDays > 5 ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
  const res = await fetch(`${base}?latitude=${lat}&longitude=${lon}&start_date=${date}&end_date=${endDate}&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto`);
  const h = (await res.json()).hourly;
  if (!h?.time) throw new Error('No data');

  const idx = [];
  for (let hr = h0; hr <= h1; hr++) {
    const key = `${addDays(date, Math.floor(hr / 24))}T${String(hr % 24).padStart(2, '0')}:00`;
    const i = h.time.indexOf(key);
    if (i >= 0 && h.temperature_2m[i] != null) idx.push(i);
  }
  if (!idx.length) throw new Error('No data');
  const pick = (k) => idx.map((i) => h[k][i]).filter((v) => v != null);
  const speeds = pick('wind_speed_10m'), temps = pick('temperature_2m'), rhs = pick('relative_humidity_2m'), dirs = pick('wind_direction_10m');
  const last = (a) => a[a.length - 1];
  const gusts = pick('wind_gusts_10m');

  const windSpeed = r1(avg(speeds));
  const temp = r1(avg(temps));
  const humidity = Math.round(avg(rhs));
  const wsMin = Math.min(...speeds), wsMax = Math.max(...speeds);
  const dS = card(dirs[0]), dE = card(last(dirs));

  const out = {
    temp, tempUnit: 'F', humidity, windSpeed, windMax: r1(wsMax),
    windGust: gusts.length ? r1(Math.max(...gusts)) : '',
    windDirection: card(circMean(dirs)),
    windDirectionText: dS === dE ? dS : `${dS}→${dE}`,
    windSpeedText: wsMax - wsMin >= 1.5 ? `${Math.round(wsMin)}–${Math.round(wsMax)}` : String(windSpeed),
    tempText: Math.abs(last(temps) - temps[0]) >= 2 ? `${Math.round(temps[0])}°–${Math.round(last(temps))}°F` : `${Math.round(temp)}°F`,
    humidityText: Math.abs(last(rhs) - rhs[0]) >= 5 ? `${Math.round(rhs[0])}%→${Math.round(last(rhs))}% RH` : `${humidity}% RH`,
    wxSource: 'api',
  };
  out.wxKey = wxKey(out);
  return out;
};
