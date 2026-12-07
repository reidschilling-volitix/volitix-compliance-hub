import { haversineDist } from './geometry';

export const MAX_BUBBLE_NM = 2;
export const BUBBLE_PAD_NM = 0.5;
export const DEFAULT_START_TIME = '08:00';
export const DEFAULT_PRE_MIN = 60;
export const DEFAULT_POST_MIN = 120;
export const PLANNABLE_STATUSES = ['Scheduled', 'In Progress', 'Paused (Weather Hold)'];

const M_PER_NM = 1852;
const nm = (a, b) => haversineDist(a, b) / M_PER_NM;
const pad2 = (n) => String(n).padStart(2, '0');

// FAA format: DDMMSS + N/S for latitude, DDDMMSS + E/W for longitude.
export const toFaaDms = (decimal, isLon) => {
  const value = parseFloat(decimal);
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  let totalSec = Math.round(abs * 3600);
  const deg = Math.floor(totalSec / 3600);
  totalSec -= deg * 3600;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec - min * 60;
  const hemi = isLon ? (value < 0 ? 'W' : 'E') : (value < 0 ? 'S' : 'N');
  return `${String(deg).padStart(isLon ? 3 : 2, '0')}${pad2(min)}${pad2(sec)}${hemi}`;
};

// Local wall-clock (YYYY-MM-DD + HH:MM) to a UTC Date, using a fixed hour offset (company.timezone).
export const localToUtcDate = (dateStr, timeStr, tzOffsetHours) => {
  const [y, mo, d] = String(dateStr || '').split('-').map((n) => parseInt(n, 10));
  const [h, mi] = String(timeStr || DEFAULT_START_TIME).split(':').map((n) => parseInt(n, 10));
  if (!y || !mo || !d) return null;
  return new Date(Date.UTC(y, mo - 1, d, h || 0, mi || 0) - (Number(tzOffsetHours) || 0) * 3600000);
};

// YYMMDDHHMM, the format used in FAA NOTAM text.
export const formatFaaUtc = (date) => {
  if (!date) return '';
  return `${pad2(date.getUTCFullYear() % 100)}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}`;
};

export const formatReadableUtc = (date) => {
  if (!date) return '';
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}Z`;
};

const jobPoints = (job) => {
  const fields = Array.isArray(job.fields) && job.fields.length > 0 ? job.fields : [job];
  return fields
    .map((f) => [parseFloat(f.finalLat || f.latDec || job.finalLat || job.latDec), parseFloat(f.finalLon || f.lonDec || job.finalLon || job.lonDec)])
    .filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
};

const enclose = (points) => {
  const lats = points.map((p) => p[0]);
  const lons = points.map((p) => p[1]);
  const center = [(Math.min(...lats) + Math.max(...lats)) / 2, (Math.min(...lons) + Math.max(...lons)) / 2];
  const cover = Math.max(...points.map((p) => nm(center, p)));
  return { center, cover };
};

// Builds bubbles (<= MAX_BUBBLE_NM) from the ETAs Smart Route saved on each work order.
export const planBubblesFromRoutes = (workOrders, date, preMin = DEFAULT_PRE_MIN, postMin = DEFAULT_POST_MIN) => {
  const eligible = [];
  const unrouted = [];
  (workOrders || []).forEach((job) => {
    if (!PLANNABLE_STATUSES.includes(job.status) || job.date !== date) return;
    const points = jobPoints(job);
    const startMs = job.routeDate === date && job.etaStart ? new Date(job.etaStart).getTime() : NaN;
    const endMs = job.routeDate === date && job.etaEnd ? new Date(job.etaEnd).getTime() : NaN;
    if (points.length === 0 || !Number.isFinite(startMs) || !Number.isFinite(endMs)) { unrouted.push(job); return; }
    eligible.push({ job, points, startMs, endMs });
  });
  eligible.sort((a, b) => a.startMs - b.startMs);

  const groups = [];
  eligible.forEach((item) => {
    let best = null;
    groups.forEach((g) => {
      const { cover } = enclose([...g.points, ...item.points]);
      if (cover + BUBBLE_PAD_NM <= MAX_BUBBLE_NM && (!best || cover < best.cover)) best = { g, cover };
    });
    if (best) {
      best.g.items.push(item);
      best.g.points.push(...item.points);
    } else {
      groups.push({ items: [item], points: [...item.points] });
    }
  });

  const bubbles = groups.map((g, i) => {
    const { center, cover } = enclose(g.points);
    const earliestMs = Math.min(...g.items.map((it) => it.startMs));
    const latestMs = Math.max(...g.items.map((it) => it.endMs));
    return {
      key: `bubble-${i + 1}`,
      label: `Bubble ${i + 1}`,
      lat: center[0],
      lon: center[1],
      radiusNm: Math.min(MAX_BUBBLE_NM, Math.ceil((cover + BUBBLE_PAD_NM) * 10) / 10),
      earliestMs,
      latestMs,
      startUtc: new Date(earliestMs - preMin * 60000),
      endUtc: new Date(latestMs + postMin * 60000),
      crews: [...new Set(g.items.map((it) => it.job.routeCrew).filter((c) => Number.isInteger(c)))].map((c) => c + 1).sort(),
      jobs: g.items.map((it) => it.job),
    };
  });
  return { bubbles, unrouted };
};

export const buildBubbleScript = ({ notamNumber, companyName, exemptionNo, lat, lon, radiusNm, startUtc, endUtc }) =>
  `!FDC UAS ${notamNumber || 'XXXX'} AIRSPACE UAS OPS ${companyName || 'SPRAY OPS'} PART 137 ARIAL APPLICATION ${radiusNm}NM RADIUS OF ${toFaaDms(lat, false)}${toFaaDms(lon, true)} SFC-200FT AGL. PURSUANT TO EXEMPTION ${exemptionNo || 'N/A'}. ${formatFaaUtc(startUtc)}-${formatFaaUtc(endUtc)}.`;

// Whether a job's route ETAs and location sit inside an active (non-cancelled) NOTAM bubble.
export const getJobCoverage = (job, notams, tzOffsetHours) => {
  const linked = (notams || []).filter((n) => n.status !== 'Cancelled' && Array.isArray(n.workOrderIds) && n.workOrderIds.includes(job.id));
  if (linked.length === 0) return { state: 'none' };
  const points = jobPoints(job);
  const jobStart = job.etaStart ? new Date(job.etaStart) : (job.date ? localToUtcDate(job.date, DEFAULT_START_TIME, tzOffsetHours) : null);
  const jobEnd = job.etaEnd ? new Date(job.etaEnd) : jobStart;
  const ok = linked.some((n) => {
    const lat = parseFloat(n.centerLat); const lon = parseFloat(n.centerLon); const r = parseFloat(n.radius);
    if (![lat, lon, r].every(Number.isFinite)) return true;
    const inRadius = points.every((p) => nm([lat, lon], p) <= r);
    const inWindow = !jobStart || !n.windowStartUtc || (jobStart >= new Date(n.windowStartUtc) && jobEnd <= new Date(n.windowEndUtc));
    return inRadius && inWindow;
  });
  return { state: ok ? 'covered' : 'outside', notams: linked };
};
