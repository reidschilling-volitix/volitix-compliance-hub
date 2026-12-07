import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle, Clock, Cloud, Navigation, Pencil, Thermometer, Wind, Droplets, AlertTriangle, Home, MapPin, Shuffle, X } from 'lucide-react';
import { Button, Card, Input, tw } from './ui/components';
import { getJobAcres } from '../utils/geometry';
import { getDroneRegistration } from '../utils/uoaForm';

const getDistanceMiles = (lat1, lon1, lat2, lon2) => {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 3958.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

// Extract signed decimal lat/lon from a work order (handles finalLat or latDec+latDecDir)
const getJobLat = (job, fallback) => {
  if (job.finalLat != null && job.finalLat !== '') {
    const v = parseFloat(job.finalLat);
    if (!isNaN(v)) return v;
  }
  if (job.latDec != null && job.latDec !== '') {
    const v = parseFloat(job.latDec);
    if (!isNaN(v)) return job.latDecDir === 'S' ? -Math.abs(v) : Math.abs(v);
  }
  return fallback;
};
const getJobLon = (job, fallback) => {
  if (job.finalLon != null && job.finalLon !== '') {
    const v = parseFloat(job.finalLon);
    if (!isNaN(v)) return v;
  }
  if (job.lonDec != null && job.lonDec !== '') {
    const v = parseFloat(job.lonDec);
    if (!isNaN(v)) return job.lonDecDir === 'W' ? -Math.abs(v) : Math.abs(v);
  }
  return fallback;
};

// Parse KML coordinates to get bounding box field depth (shorter axis in feet)
const FIELD_COMPLEXITY_PRESETS = {
  simple:       { label: 'Simple',       efficiency: 0.90, desc: 'Large, open, rectangular' },
  moderate:     { label: 'Moderate',     efficiency: 0.75, desc: 'Some corners / slight curve' },
  complex:      { label: 'Complex',      efficiency: 0.60, desc: 'Many turns / L-shape' },
  very_complex: { label: 'Very Complex', efficiency: 0.45, desc: 'Tight turns, odd geometry' },
};

// Parse KML to get bounding box field depth AND auto-detect shape complexity
const getKmlFieldInfo = (kmlData, fallbackAcres) => {
  const fallbackDepth = Math.sqrt(fallbackAcres * 43560);
  if (!kmlData) return { depthFt: fallbackDepth, complexityKey: null };
  try {
    const match = kmlData.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
    if (!match) return { depthFt: fallbackDepth, complexityKey: null };
    const pts = match[1].trim().split(/\s+/).map((p) => {
      const [lon, lat] = p.split(',').map(Number);
      return { lat, lon };
    }).filter((p) => !isNaN(p.lat) && !isNaN(p.lon));
    if (pts.length < 3) return { depthFt: fallbackDepth, complexityKey: null };
    const lats = pts.map((p) => p.lat);
    const lons = pts.map((p) => p.lon);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLon = Math.min(...lons), maxLon = Math.max(...lons);
    const midLat = (minLat + maxLat) / 2;
    const cosLat = Math.cos(midLat * Math.PI / 180);
    const heightFt = (maxLat - minLat) * 364000;
    const widthFt  = (maxLon - minLon) * 364000 * cosLat;
    const depthFt  = Math.min(heightFt, widthFt);
    // Perimeter and area in degree-space (ratio is what matters for compactness)
    let perimDeg = 0;
    for (let i = 0; i < pts.length; i++) {
      const n = pts[(i + 1) % pts.length];
      const dLat = n.lat - pts[i].lat;
      const dLon = (n.lon - pts[i].lon) * cosLat;
      perimDeg += Math.sqrt(dLat * dLat + dLon * dLon);
    }
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const n = pts[(i + 1) % pts.length];
      area += (pts[i].lon + n.lon) * (n.lat - pts[i].lat);
    }
    area = Math.abs(area) / 2 * cosLat;
    // Isoperimetric compactness: ~0.785 = square, lower = more irregular/turny
    const compactness = perimDeg > 0 ? (4 * Math.PI * area) / (perimDeg * perimDeg) : 0.5;
    let complexityKey;
    if      (compactness > 0.65) complexityKey = 'simple';
    else if (compactness > 0.45) complexityKey = 'moderate';
    else if (compactness > 0.25) complexityKey = 'complex';
    else                         complexityKey = 'very_complex';
    return { depthFt, complexityKey };
  } catch {
    return { depthFt: fallbackDepth, complexityKey: null };
  }
};

// Two drones working one job finish about 1.85x faster, not 2x (shared pit time).
const MULTI_DRONE_EFFICIENCY = 0.925;

// Manually flown (over trees/brush) jobs run ~90% of the rated spray speed; 8-10 ac/hr measured at 6 GPA.
const MANUAL_FLIGHT_EFFICIENCY = 0.9;

// Accurate spray duration using tank refill + battery swap stops
const calcSprayRange = (job, fleetArr) => {
  const acres = getJobAcres(job);
  const gpa = parseFloat(job.appRate) || 2;
  const tenderDistFt = parseFloat(job.tenderDistFt) || 150;
  const isManualFlight = job.manualFlightMode || false;

  if (!acres) return { min: 0.5, max: 1.0, stops: 0, totalStopTimeMins: 0, sprayMins: 0 };

  const selected = (fleetArr || []).filter((f) => (job.selectedAircraft || []).includes(f.id));

  // Per-drone spray rate at actual GPA (manufacturer rate is at 2 GPA); crew speedup is applied to total time below
  const rateAt = (d) => (parseFloat(d.sprayRate) || 30) * (2 / Math.max(gpa, 0.5));
  const totalRateAcHr = selected.length > 0
    ? selected.reduce((s, d) => s + rateAt(d), 0) / selected.length
    : 30 * (2 / Math.max(gpa, 0.5));
  const speedup = selected.length > 1 ? selected.length * MULTI_DRONE_EFFICIENCY : 1;

  // Average per-drone specs (falls back to safe defaults)
  const avg = (key, def) => selected.length > 0
    ? selected.reduce((s, d) => s + (parseFloat(d[key]) || def), 0) / selected.length
    : def;

  const avgTankL      = avg('tankCapacity', 40);
  const avgBatteryMin = avg('batteryMins', 22);
  const avgFerryMph   = avg('maxSpeedMph', 25);

  // Field complexity reduces both effective spray rate (turns waste time) and
  // effective battery (turns = high-amp acceleration spikes = faster drain)
  const complexityKey    = job.fieldComplexity || 'moderate';
  const fieldEfficiency  = isManualFlight ? MANUAL_FLIGHT_EFFICIENCY : (FIELD_COMPLEXITY_PRESETS[complexityKey]?.efficiency ?? 0.75);
  const effectiveRateAcHr    = totalRateAcHr * fieldEfficiency;
  const effectiveBatteryMin  = avgBatteryMin * fieldEfficiency;

  const sprayMins = (acres / effectiveRateAcHr) * 60;

  // Tank stops: how many mid-field refills needed (first tank load is pre-flight)
  const tankGal   = avgTankL * 0.264172;
  const totalGal  = acres * gpa;
  const tankStops = Math.max(0, Math.ceil(totalGal / tankGal) - 1);

  // Field depth: use KML bounding box shorter axis if available, else square approx
  const { depthFt: fieldDepthFt } = getKmlFieldInfo(job.kmlData, acres);
  const ferryFtPerMin = (avgFerryMph * 5280) / 60;

  // Battery stops: simulate flight time per segment using effective battery duration
  const simulateBatteryStops = (numStops) => {
    const sprayPerSeg = sprayMins / (numStops + 1);
    let flightTime = 0;
    let batStops = 0;
    for (let k = 1; k <= numStops; k++) {
      const fraction = k / (numStops + 1);
      const ferryFt = fraction * fieldDepthFt + tenderDistFt;
      const ferryRoundTrip = (ferryFt * 2) / ferryFtPerMin;
      flightTime += sprayPerSeg + ferryRoundTrip;
      if (flightTime >= effectiveBatteryMin) {
        batStops++;
        flightTime = 0;
      }
    }
    return batStops;
  };

  // Two-pass refinement
  const batteryStopsPass1 = simulateBatteryStops(tankStops);
  const stopsPass1 = Math.max(tankStops, batteryStopsPass1);
  const batteryStops = simulateBatteryStops(stopsPass1);
  const stops = Math.max(tankStops, batteryStops);

  // Progressive ferry time (each stop farther from tender)
  let totalStopTimeMins = 0;
  for (let k = 1; k <= stops; k++) {
    const fraction = k / (stops + 1);
    const ferryFt = fraction * fieldDepthFt + tenderDistFt;
    const roundTripMins = (ferryFt * 2) / ferryFtPerMin;
    totalStopTimeMins += roundTripMins + 3;
  }

  // Payload warning: loaded ferry leg vs effective battery
  const deepestFerryFt  = fieldDepthFt + tenderDistFt;
  const ferryOutMins    = (deepestFerryFt / ferryFtPerMin) * 1.35;
  const ferryReturnMins = (deepestFerryFt / ferryFtPerMin) * 0.65;
  const sprayPerSegWarn = stops > 0 ? sprayMins / (stops + 1) : sprayMins;
  const worstCycleUsage = (ferryOutMins + sprayPerSegWarn + ferryReturnMins) / effectiveBatteryMin;
  const payloadWarn     = ferryOutMins / effectiveBatteryMin > 0.35 || worstCycleUsage > 0.9;
  const ferryBatteryPct = Math.round((ferryOutMins / effectiveBatteryMin) * 100);

  // Setup/mix/unstrap is added per stop in the route timeline, not here.
  const totalMins = (sprayMins + totalStopTimeMins) / speedup;
  const totalHrs  = totalMins / 60;

  return {
    min: parseFloat(Math.max(0.2, (totalHrs * 0.92)).toFixed(1)),
    max: parseFloat(Math.max(0.3, (totalHrs * 1.08)).toFixed(1)),
    stops,
    totalStopTimeMins: Math.round(totalStopTimeMins / speedup),
    avgStopTimeMins: stops > 0 ? Math.round(totalStopTimeMins / stops) : 0,
    sprayMins: Math.round(sprayMins / speedup),
    speedup,
    droneCount: selected.length,
    tankStops,
    batteryStops,
    payloadWarn,
    ferryBatteryPct,
    complexityKey,
    fieldEfficiency,
  };
};

// County-road grid winding factor on straight-line distance, then trailer-towing average speed.
const ROAD_WINDING_FACTOR = 1.3;
const ROAD_MPH = 38;
const MIN_DRIVE_MINS = 3;
const SETUP_MINS = 15;
const SETUP_MINS_APP_SWITCH = 20;

const estimateDrive = (fromLat, fromLon, toLat, toLon) => {
  const miles = getDistanceMiles(fromLat, fromLon, toLat, toLon) * ROAD_WINDING_FACTOR;
  return { miles: miles.toFixed(1), driveMins: Math.max(MIN_DRIVE_MINS, Math.round((miles / ROAD_MPH) * 60)) };
};

// Liquid spray vs dry spreader/cover-crop work; inferred from product text since jobs carry no explicit type.
const isDryJob = (job) => {
  const text = [job.pesticideType, job.chemical, job.title, ...(Array.isArray(job.products) ? job.products : [])].filter(Boolean).join(' ');
  return /\b(dry|granul\w*|spreader|cover\s*crop|seed\w*|pellet\w*)\b/i.test(text);
};

const formatClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// Nearest-neighbor optimization starting from home base
const optimizeRoute = (jobs, homeLat, homeLon) => {
  if (jobs.length <= 1) return jobs;
  const remaining = [...jobs];
  const ordered = [];
  let curLat = homeLat;
  let curLon = homeLon;
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    remaining.forEach((job, idx) => {
      const jLat = getJobLat(job, homeLat);
      const jLon = getJobLon(job, homeLon);
      const d = getDistanceMiles(curLat, curLon, jLat, jLon);
      if (d < bestDist) { bestDist = d; bestIdx = idx; }
    });
    const next = remaining.splice(bestIdx, 1)[0];
    ordered.push(next);
    curLat = getJobLat(next, curLat);
    curLon = getJobLon(next, curLon);
  }
  return ordered;
};

const US_CENTER_LAT = 39.82;
const US_CENTER_LON = -98.57;

const CrewRoute = ({ workOrders, notify, defaultLat, defaultLon, fleet = [], setWorkOrders, onComplete, targetDate, crewIdx, crewJobIds, crewCount, onMoveJob, runTick, crewDrones = [], onToggleDrone, conflictDrones = [] }) => {
  const [startTime, setStartTime] = useState('08:00');
  const [routeData, setRouteData] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [editJobId, setEditJobId] = useState(null);
  const [editDraft, setEditDraft] = useState({});

  // Caches — keyed by coords/date so re-ordering/editing doesn't re-fetch APIs
  const weatherCache = useRef({}); // `${lat},${lon},${date}` → full hourly object
  const driveCache = useRef({});   // `${fromLat},${fromLon},${toLat},${toLon}` → {miles, driveMins}
  const routeGenerated = useRef(false);
  const prevJobIds = useRef('');

  const homeLat = parseFloat(defaultLat) || US_CENTER_LAT;
  const homeLon = parseFloat(defaultLon) || US_CENTER_LON;
  const hasHomeBase = !!(parseFloat(defaultLat) && parseFloat(defaultLon));

  const dayJobs = useMemo(() => {
    return workOrders.filter((w) => {
      if (!w.isScheduled || w.date !== targetDate) return false;
      if (crewJobIds && !crewJobIds.includes(w.id)) return false;
      return !!(w.finalLat || w.latDec || w.kmlData);
    });
  }, [workOrders, targetDate, crewJobIds]);

  const [orderedJobs, setOrderedJobs] = useState([]);

  useEffect(() => {
    const ids = dayJobs.map((j) => j.id).sort().join(',');
    if (ids !== prevJobIds.current) {
      // New/removed jobs — re-optimize and clear everything
      prevJobIds.current = ids;
      setOrderedJobs(optimizeRoute(dayJobs, homeLat, homeLon));
      weatherCache.current = {};
      driveCache.current = {};
      routeGenerated.current = false;
      setRouteData([]);
    } else {
      // Same job set, only data changed (status, completedTime, etc.) — update in place
      setOrderedJobs((prev) => prev.map((j) => {
        const updated = dayJobs.find((d) => d.id === j.id);
        return updated ? { ...j, ...updated } : j;
      }));
    }
  }, [dayJobs]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clear weather cache when date changes (drive cache stays valid — same coords)
  useEffect(() => {
    weatherCache.current = {};
    routeGenerated.current = false;
    setRouteData([]);
  }, [targetDate]);

  const reOptimize = () => {
    setOrderedJobs(optimizeRoute(dayJobs, homeLat, homeLon));
    notify('Route re-optimized from home base.', 'success');
  };

  const moveJob = (index, direction) => {
    const next = [...orderedJobs];
    if (direction === 'up' && index > 0) {
      [next[index], next[index - 1]] = [next[index - 1], next[index]];
    } else if (direction === 'down' && index < next.length - 1) {
      [next[index], next[index + 1]] = [next[index + 1], next[index]];
    }
    setOrderedJobs(next);
  };

  const updateJobHours = (id, field, value) => {
    setOrderedJobs((jobs) => jobs.map((j) => (j.id === id ? { ...j, [field]: value } : j)));
  };

  const openEdit = (job) => {
    setEditJobId(job.id);
    const { complexityKey: kmlComplexity } = getKmlFieldInfo(job.kmlData, getJobAcres(job));
    setEditDraft({ selectedAircraft: job.selectedAircraft || [], tenderDistFt: job.tenderDistFt || '', appRate: job.appRate || '', fieldComplexity: job.fieldComplexity || kmlComplexity || 'moderate' });
  };

  const toggleDroneInEdit = (droneId) => {
    const current = editDraft.selectedAircraft || [];
    const next = current.includes(droneId) ? current.filter((id) => id !== droneId) : [...current, droneId];
    setEditDraft({ ...editDraft, selectedAircraft: next });
  };

  const saveJobEdit = () => {
    if (!editJobId || !setWorkOrders) return;
    const updates = { selectedAircraft: editDraft.selectedAircraft, tenderDistFt: editDraft.tenderDistFt, appRate: editDraft.appRate, fieldComplexity: editDraft.fieldComplexity };
    setWorkOrders((prev) => prev.map((w) => w.id === editJobId ? { ...w, ...updates } : w));
    setOrderedJobs((jobs) => jobs.map((j) => j.id === editJobId ? { ...j, ...updates } : j));
    setEditJobId(null);
    setEditDraft({});
    notify('Work order updated.', 'success');
  };

  const runCalculation = useCallback(async ({ silent = false } = {}) => {
    if (orderedJobs.length === 0) {
      if (!silent) notify('No scheduled mapped jobs found for this date.', 'error');
      return;
    }
    if (!silent) {
      setIsLoading(true);
      notify('Pinging weather satellites for route...', 'info');
    }

    try {
      const newRouteData = [];
      const startDt = new Date(`${targetDate}T${startTime}:00`);
      let currentTime = startDt.getTime();

      for (let i = 0; i < orderedJobs.length; i++) {
        const job = orderedJobs[i];
        const lat = getJobLat(job, homeLat);
        const lon = getJobLon(job, homeLon);
        const fromLat = i === 0 ? homeLat : getJobLat(orderedJobs[i - 1], homeLat);
        const fromLon = i === 0 ? homeLon : getJobLon(orderedJobs[i - 1], homeLon);

        // Drive: straight-line x winding factor at trailer speed
        const driveData = estimateDrive(fromLat, fromLon, lat, lon);
        currentTime += driveData.driveMins * 60000;

        const transitData = { miles: driveData.miles, driveMins: driveData.driveMins, fromHome: i === 0 };
        const sprayRange = calcSprayRange(job, fleet);
        const arriveMs = currentTime;
        const etaString = formatClock(arriveMs);

        // Setup/mix/unstrap on arrival; longer when switching between liquid and dry work
        const switchesType = i > 0 && isDryJob(job) !== isDryJob(orderedJobs[i - 1]);
        const setupMins = switchesType ? SETUP_MINS_APP_SWITCH : SETUP_MINS;
        const sprayStartMs = arriveMs + setupMins * 60000;
        const etaEndMin = formatClock(sprayStartMs + sprayRange.min * 3600000);
        const etaEndMax = formatClock(sprayStartMs + sprayRange.max * 3600000);
        const endMs = sprayStartMs + sprayRange.max * 3600000;
        const setupInfo = { mins: setupMins, switchesType, sprayStart: formatClock(sprayStartMs) };

        // Weather: whole-day hourly arrays are in the stop's local time, so match by the stop's local clock hour.
        const wxKey = `${lat.toFixed(5)},${lon.toFixed(5)},${targetDate}`;
        let wx = weatherCache.current[wxKey];
        if (!wx) {
          try {
            const nextDate = new Date(new Date(`${targetDate}T12:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
            const wxController = new AbortController();
            const wxTimer = setTimeout(() => wxController.abort(), 8000);
            const res = await fetch(
              `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&start_date=${targetDate}&end_date=${nextDate}&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto`,
              { signal: wxController.signal }
            );
            clearTimeout(wxTimer);
            const parsed = await res.json();
            if (parsed.hourly) {
              wx = { hourly: parsed.hourly, offsetSec: parsed.utc_offset_seconds || 0 };
              weatherCache.current[wxKey] = wx;
            }
          } catch (_) { /* leave wx undefined */ }
        }

        // "YYYY-MM-DDTHH:00" in the stop's local time, built from the arrival instant and the forecast's UTC offset.
        const wxIdx = wx ? wx.hourly.time.indexOf(new Date(arriveMs + wx.offsetSec * 1000).toISOString().slice(0, 13) + ':00') : -1;

        if (wx && wxIdx >= 0) {
          const h = wx.hourly;
          const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
          let wd = h.wind_direction_10m[wxIdx];
          const dirIdx = Math.round(((wd %= 360) < 0 ? wd + 360 : wd) / 45) % 8;
          newRouteData.push({
            job, eta: etaString,
            temp: h.temperature_2m[wxIdx],
            humidity: h.relative_humidity_2m[wxIdx],
            windSpeed: h.wind_speed_10m[wxIdx],
            windDir: dirs[dirIdx],
            transit: transitData, setup: setupInfo, sprayRange, etaEndMin, etaEndMax, arriveMs, endMs,
          });
        } else {
          newRouteData.push({ job, eta: etaString, transit: transitData, setup: setupInfo, sprayRange, etaEndMin, etaEndMax, arriveMs, endMs, error: 'Forecast unavailable for this hour' });
        }

        const sprayHrs = (sprayRange.min + sprayRange.max) / 2;
        if (job.completedTime) {
          const [ch, cm] = job.completedTime.split(':').map(Number);
          const anchorDt = new Date(`${targetDate}T00:00:00`);
          anchorDt.setHours(ch, cm, 0, 0);
          currentTime = anchorDt.getTime();
        } else {
          currentTime = sprayStartMs + sprayHrs * 60 * 60 * 1000;
        }
      }

      setRouteData(newRouteData);
      routeGenerated.current = true;

      // Persist ETAs so the NOTAM tab can read them; skip unchanged jobs to avoid a recalc loop.
      const patches = {};
      newRouteData.forEach((rd, i) => {
        const patch = { routeCrew: crewIdx, routeDate: targetDate, routeOrder: i + 1, etaStart: new Date(rd.arriveMs).toISOString(), etaEnd: new Date(rd.endMs).toISOString() };
        const j = rd.job;
        if (Object.keys(patch).some((k) => j[k] !== patch[k])) patches[j.id] = patch;
      });
      if (setWorkOrders && Object.keys(patches).length > 0) {
        setWorkOrders((prev) => prev.map((w) => (patches[w.id] ? { ...w, ...patches[w.id] } : w)));
      }
      if (!silent) notify('Smart Route & Weather Generated', 'success');
    } catch (err) {
      if (!silent) notify('Failed to fetch route weather data.', 'error');
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [orderedJobs, startTime, targetDate, fleet, homeLat, homeLon, notify, crewIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  // Parent's "Generate All Crews" button bumps runTick.
  useEffect(() => {
    if (runTick > 0 && orderedJobs.length > 0) runCalculation({ silent: true });
  }, [runTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-recalculate silently after any change once route has been generated at least once
  useEffect(() => {
    if (!routeGenerated.current || orderedJobs.length === 0) return;
    const t = setTimeout(() => runCalculation({ silent: true }), 350);
    return () => clearTimeout(t);
  }, [orderedJobs, startTime, runCalculation]);

  // Records an early/actual finish without opening the full completion form; the mission log can be entered later from the dashboard.
  const quickDone = (job, time) => {
    if (!setWorkOrders || !time) return;
    setWorkOrders((prev) => prev.map((w) => (w.id === job.id ? { ...w, status: 'Completed', completedTime: time } : w)));
    notify(`Marked done at ${time}. Later stops re-time from there. Enter the mission log later from the dashboard.`, 'success');
  };

  const crewSelect = (job) => (crewCount > 1 && onMoveJob ? (
    <select
      className="bg-slate-950 border border-slate-700 text-slate-300 rounded-xl px-2 py-1.5 text-[9px] font-black uppercase tracking-widest outline-none"
      value={crewIdx}
      title="Move to crew"
      onChange={(e) => onMoveJob(job.id, Number(e.target.value))}
    >
      {Array.from({ length: crewCount }, (_, k) => <option key={k} value={k}>Crew {k + 1}</option>)}
    </select>
  ) : null);

  return (
    <div className="space-y-8 animate-fade-in min-w-0">
      <Card className="space-y-6">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-black uppercase tracking-widest text-slate-100">Crew {crewIdx + 1}</h3>
          <span className="text-[10px] font-black uppercase tracking-widest text-slate-500">{orderedJobs.length} stop{orderedJobs.length === 1 ? '' : 's'}</span>
        </div>
        {fleet.length > 0 && onToggleDrone && (
          <div>
            <p className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-2">Aircraft for this crew</p>
            <div className="flex flex-wrap gap-2">
              {fleet.map((d) => {
                const sel = crewDrones.includes(d.id);
                const conflict = conflictDrones.includes(d.id);
                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => onToggleDrone(crewIdx, d.id)}
                    title={conflict ? 'Also assigned to another crew' : undefined}
                    className={`px-3 py-2 rounded-xl border text-[10px] font-black uppercase tracking-widest transition-all ${sel ? (conflict ? 'bg-amber-400 text-[#020617] border-amber-400' : 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]') : 'bg-slate-900 border-slate-700 text-slate-500 hover:border-[#9cd33b]/50'}`}
                  >
                    {getDroneRegistration(d)}{d.model ? ` - ${d.model}` : ''}
                  </button>
                );
              })}
            </div>
            {crewDrones.length > 1 && (
              <p className="text-[9px] text-[#9cd33b] font-bold mt-1">{crewDrones.length} aircraft working together: jobs finish about {(crewDrones.length * MULTI_DRONE_EFFICIENCY).toFixed(2)}x faster.</p>
            )}
            {crewDrones.some((id) => conflictDrones.includes(id)) && (
              <p className="text-[9px] text-amber-400 font-bold mt-1">Highlighted aircraft are assigned to more than one crew.</p>
            )}
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-end">
          <Input label="Departure from Base" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
          <Button onClick={() => runCalculation()} disabled={isLoading || orderedJobs.length === 0} className="w-full h-[54px]">
            {isLoading ? 'Pinging Satellites...' : routeGenerated.current ? 'Refresh Forecast' : 'Generate Route Forecast'}
          </Button>
        </div>

        {orderedJobs.length === 0 ? (
          <div className="text-center py-12 border-2 border-dashed border-slate-800 rounded-3xl text-slate-500 font-bold uppercase tracking-widest text-[10px]">
            No scheduled mapped jobs found for {targetDate}.
          </div>
        ) : routeData.length === 0 ? (
          <div className="space-y-4 mt-8">
            <div className="flex items-center justify-between">
              <h3 className="text-[#9cd33b] font-black uppercase text-[10px] tracking-widest border-b border-slate-800 pb-2 flex-1">Job Sequence — Auto-Optimized by Distance</h3>
              <button
                type="button"
                onClick={reOptimize}
                className="ml-4 flex items-center gap-2 px-3 py-1.5 rounded-xl border border-[#9cd33b]/30 text-[#9cd33b] text-[9px] font-black uppercase tracking-widest hover:bg-[#9cd33b]/10 transition-colors shrink-0"
              >
                <Shuffle size={11} /> Re-Optimize
              </button>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-3xl p-2 space-y-2">
              {/* Home base origin */}
              <div className="flex items-center gap-4 px-4 py-3 rounded-2xl border border-slate-800 bg-slate-900/40 opacity-60">
                <div className="bg-slate-800 text-slate-400 w-8 h-8 rounded-full flex items-center justify-center shrink-0">
                  <Home size={14} />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-black text-slate-400 uppercase">Home Base</p>
                  <p className="text-[10px] text-slate-600 font-mono mt-0.5">Departure at {startTime}</p>
                </div>
              </div>
              {orderedJobs.map((job, i) => {
                const jLat = getJobLat(job, homeLat);
                const jLon = getJobLon(job, homeLon);
                const fromLat = i === 0 ? homeLat : getJobLat(orderedJobs[i - 1], homeLat);
                const fromLon = i === 0 ? homeLon : getJobLon(orderedJobs[i - 1], homeLon);
                const { miles: distMilesStr, driveMins } = estimateDrive(fromLat, fromLon, jLat, jLon);
                const distMiles = parseFloat(distMilesStr);
                return (
                  <div key={job.id}>
                    {/* Drive segment */}
                    <div className="flex items-center gap-3 px-4 py-1.5 opacity-50">
                      <div className="w-8 flex justify-center shrink-0">
                        <div className="h-full w-px border-l border-dashed border-slate-700"></div>
                      </div>
                      <div className="flex items-center gap-2 text-[9px] font-black uppercase text-slate-500">
                        <Navigation size={10} className="text-blue-400" />
                        {i === 0 ? 'From Home Base' : 'Drive'}: {distMiles.toFixed(1)} mi (~{driveMins} min)
                      </div>
                    </div>
                    {/* Job card */}
                    <div className="bg-slate-900 rounded-2xl border border-slate-800/50 overflow-hidden">
                      <div className="flex flex-col md:flex-row md:justify-between md:items-center gap-4 p-4">
                        <div className="flex items-center gap-4 min-w-0">
                          <div className="bg-[#9cd33b]/10 text-[#9cd33b] w-8 h-8 rounded-full flex items-center justify-center font-black text-xs shrink-0">{i + 1}</div>
                          <div className="min-w-0">
                            <p className="text-sm font-black text-slate-200 uppercase truncate">{job.title || job.customer}</p>
                            <p className="text-[10px] text-slate-500 font-mono mt-1 truncate">{getJobAcres(job).toFixed(2)} AC | {job.appRate ? `${job.appRate} GPA` : '2 GPA (default)'} | {job.chemical}{job.manualFlightMode ? ' | 🎮 Manual Flight' : ''}</p>
                        {/* Duration estimate with stops breakdown */}
                            {(() => {
                              const sr = calcSprayRange(job, fleet);
                              return (
                                <>
                                  <p className="text-[10px] text-[#9cd33b] font-black mt-1 flex items-center gap-1.5 flex-wrap">
                                    <Clock size={10} /> Est. {sr.min.toFixed(1)}–{sr.max.toFixed(1)} hrs on-site
                                    {sr.stops > 0 && (
                                      <span className="text-slate-500 font-bold">• {sr.stops} load{sr.stops > 1 ? 's' : ''} • ~{sr.totalStopTimeMins} min pit time</span>
                                    )}
                                  </p>
                                  {sr.payloadWarn && (
                                    <p className="text-[9px] text-amber-400 font-black mt-1 flex items-center gap-1.5">
                                      <AlertTriangle size={10} />
                                      Payload reduction likely — ferry consumes ~{sr.ferryBatteryPct}% of battery (loaded leg). Consider partial tank loads.
                                    </p>
                                  )}
                                </>
                              );
                            })()}
                            {/* Assigned drones */}
                            {(job.selectedAircraft || []).length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-1">
                                {(job.selectedAircraft || []).map((id) => (
                                  <span key={id} className="text-[9px] bg-slate-800 text-slate-400 px-2 py-0.5 rounded-full font-mono">{id}</span>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 border-t border-slate-800 md:border-0 pt-3 md:pt-0">
                          {crewSelect(job)}
                          <button
                            type="button"
                            onClick={() => editJobId === job.id ? (setEditJobId(null), setEditDraft({})) : openEdit(job)}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-700 text-slate-400 hover:text-[#9cd33b] hover:border-[#9cd33b]/40 text-[9px] font-black uppercase tracking-widest transition-colors"
                          >
                            {editJobId === job.id ? <X size={11} /> : <Pencil size={11} />}
                            {editJobId === job.id ? 'Cancel' : 'Edit'}
                          </button>
                          <div className="flex flex-col gap-1 border-l border-slate-800 pl-3">
                            <button onClick={() => moveJob(i, 'up')} disabled={i === 0} className="p-0.5 text-slate-500 hover:text-white disabled:opacity-20 transition-colors" type="button">
                              <ArrowUp size={14} />
                            </button>
                            <button onClick={() => moveJob(i, 'down')} disabled={i === orderedJobs.length - 1} className="p-0.5 text-slate-500 hover:text-white disabled:opacity-20 transition-colors" type="button">
                              <ArrowDown size={14} />
                            </button>
                          </div>
                        </div>
                      </div>
                      {/* Inline edit panel */}
                      {editJobId === job.id && (
                        <div className="border-t border-slate-800 bg-slate-950 p-4 space-y-4">
                          {fleet.length > 0 && (
                            <div>
                              <p className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-2">Assign Drones</p>
                              <div className="flex flex-wrap gap-2">
                                {fleet.map((d) => {
                                  const sel = (editDraft.selectedAircraft || []).includes(d.id);
                                  return (
                                    <button
                                      key={d.id}
                                      type="button"
                                      onClick={() => toggleDroneInEdit(d.id)}
                                      className={`px-3 py-2 rounded-xl border text-[10px] font-black uppercase tracking-widest transition-all ${sel ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]' : 'bg-slate-900 border-slate-700 text-slate-500 hover:border-[#9cd33b]/50'}`}
                                    >
                                      {d.id}{d.model ? ` — ${d.model}` : ''}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                          <div>
                              <p className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-2">Field Complexity</p>
                              <div className="flex flex-wrap gap-2">
                                {Object.entries(FIELD_COMPLEXITY_PRESETS).map(([key, { label, efficiency, desc }]) => (
                                  <button
                                    key={key}
                                    type="button"
                                    onClick={() => setEditDraft({ ...editDraft, fieldComplexity: key })}
                                    title={`${desc} — ${Math.round(efficiency * 100)}% efficiency`}
                                    className={`px-3 py-2 rounded-xl border text-[9px] font-black uppercase tracking-widest transition-all ${editDraft.fieldComplexity === key ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]' : 'bg-slate-900 border-slate-700 text-slate-500 hover:border-[#9cd33b]/50'}`}
                                  >
                                    {label} <span className={editDraft.fieldComplexity === key ? 'opacity-60' : 'opacity-40'}>{Math.round(efficiency * 100)}%</span>
                                  </button>
                                ))}
                              </div>
                              <p className="text-[8px] text-slate-600 mt-1">{FIELD_COMPLEXITY_PRESETS[editDraft.fieldComplexity || 'moderate']?.desc} — affects effective spray rate &amp; battery duration</p>
                            </div>
                            <div className="flex items-center gap-3">
                            <div className="flex items-center gap-2">
                              <span className="text-[9px] text-slate-500 font-black uppercase">GPA</span>
                              <input type="number" step="0.1" min="0.1" placeholder="2.0" className={`${tw.input} w-16 p-2 text-center`} value={editDraft.appRate || ''} onChange={(e) => setEditDraft({ ...editDraft, appRate: e.target.value })} title="Application rate in gallons per acre" />
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-[9px] text-slate-500 font-black uppercase">Tender Dist (ft)</span>
                              <input type="number" step="any" placeholder="150" className={`${tw.input} w-16 p-2 text-center`} value={editDraft.tenderDistFt || ''} onChange={(e) => setEditDraft({ ...editDraft, tenderDistFt: e.target.value })} title="Distance from field edge to tender/trailer (feet)" />
                            </div>
                            <div className="border-t border-slate-800 pt-4 mt-4">
                              <p className="text-[9px] font-black uppercase tracking-widest text-slate-500 mb-3">Manual Flight Mode</p>
                              <div className="flex flex-col gap-3">
                                <label className="flex items-center gap-2 cursor-pointer">
                                  <input type="checkbox" checked={editDraft.manualFlightMode || false} onChange={(e) => setEditDraft({ ...editDraft, manualFlightMode: e.target.checked })} className="w-4 h-4 cursor-pointer accent-[#9cd33b]" />
                                  <span className="text-[9px] text-slate-400 font-bold uppercase">Enable manual flight mode</span>
                                </label>
                                {editDraft.manualFlightMode && (
                                  <div className="bg-slate-900/50 border border-slate-800 rounded-xl p-3">
                                    <p className="text-[8px] text-slate-500">Estimates spray speed at about 90% of rated (roughly 9 ac/hr at 6 GPA) for jobs flown by hand over trees or brush.</p>
                                  </div>
                                )}
                              </div>
                            </div>
                            <button type="button" onClick={saveJobEdit} className="mt-4 ml-auto px-4 py-2 rounded-xl bg-[#9cd33b] text-[#020617] text-[9px] font-black uppercase tracking-widest hover:bg-[#b5e85a] transition-colors">
                              Save to Work Order
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="space-y-2 mt-8 relative">
            <div className="absolute left-[4.5rem] top-8 bottom-8 w-0.5 bg-slate-800/50 hidden md:block"></div>
            <h3 className="text-[#9cd33b] font-black uppercase text-[10px] tracking-widest border-b border-slate-800 pb-2 mb-6">Forecasted Timeline</h3>

            {routeData.map((rd, i) => {
              const isHighWind = rd.windSpeed > 10;
              const isHot = rd.temp > 85;

              return (
                <div key={`${rd.job.id}-${i}`}>
                  {/* Drive segment — always shown (from home for first, job-to-job for rest) */}
                  <div className="flex flex-col md:flex-row gap-6 relative z-10 my-2 md:my-4 opacity-80">
                    <div className="md:w-36 shrink-0 flex justify-center">
                      <div className="h-8 w-0.5 border-l-2 border-dashed border-slate-700 hidden md:block"></div>
                    </div>
                    <div className="flex-1 flex items-center gap-3">
                      <div className="h-px w-8 bg-slate-700 hidden md:block"></div>
                      <div className={`border px-4 py-2 rounded-full text-[9px] font-black uppercase flex items-center gap-2 shadow-sm ${rd.transit?.fromHome ? 'bg-[#9cd33b]/5 border-[#9cd33b]/20 text-[#9cd33b]' : 'bg-slate-900 border-slate-700 text-slate-400'}`}>
                        {rd.transit?.fromHome ? <Home size={11} /> : <Navigation size={12} className="text-blue-400" />}
                        {rd.transit?.fromHome ? 'From Home Base: ' : 'Drive: '}
                        {rd.transit?.miles} mi (~{rd.transit?.driveMins} min)
                      </div>
                      {rd.setup && (
                        <div className="border px-4 py-2 rounded-full text-[9px] font-black uppercase flex items-center gap-2 shadow-sm bg-slate-900 border-slate-700 text-slate-400">
                          <Clock size={11} className="text-amber-400" />
                          Setup/mix/unstrap: {rd.setup.mins} min{rd.setup.switchesType ? ' (liquid/dry switch)' : ''} · spray starts {rd.setup.sprayStart}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col md:flex-row gap-6 relative z-10">
                    <div className="md:w-36 shrink-0 flex flex-row md:flex-col items-center md:items-start gap-3">
                      <div className={`px-4 py-2 rounded-xl font-black text-xs shadow-lg w-full text-center ${rd.job.completedTime ? 'bg-blue-500/10 border border-blue-500/30 text-blue-400' : 'bg-slate-900 border border-[#9cd33b]/50 text-[#9cd33b] shadow-[#9cd33b]/10'}`}>
                        {rd.job.completedTime ? `✓ ${rd.job.completedTime}` : rd.eta}
                      </div>
                    </div>

                    <div className={`flex-1 backdrop-blur-md border rounded-[2rem] p-4 md:p-6 shadow-xl flex flex-col md:flex-row md:items-center gap-4 md:gap-6 ${rd.job.status === 'Completed' ? 'bg-slate-900/40 border-slate-700/30 opacity-80' : 'bg-slate-900/80 border-slate-700/50'}`}>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-lg font-black uppercase text-slate-100 truncate">{rd.job.title || rd.job.customer}</h4>
                          {rd.job.status === 'Completed' && <span className="text-[9px] bg-blue-500/15 text-blue-400 border border-blue-500/30 px-2 py-0.5 rounded-full font-black uppercase tracking-widest shrink-0">Completed</span>}
                        </div>
                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-1 truncate">{rd.job.customer} | {getJobAcres(rd.job).toFixed(2)} AC</p>
                        <p className="text-[10px] text-[#9cd33b] font-black mt-1.5 flex items-center gap-1.5 flex-wrap">
                          <Clock size={10} /> Done ~{rd.etaEndMin}{rd.etaEndMax && rd.etaEndMax !== rd.etaEndMin ? `–${rd.etaEndMax}` : ''}
                          <span className="text-slate-500 font-bold">({rd.sprayRange?.min?.toFixed(1)}–{rd.sprayRange?.max?.toFixed(1)} hrs</span>
                          {rd.sprayRange?.stops > 0 && (
                            <span className="text-slate-500 font-bold">&bull; {rd.sprayRange.stops} load{rd.sprayRange.stops > 1 ? 's' : ''} &bull; ~{rd.sprayRange.totalStopTimeMins} min pit time</span>
                          )}
                          <span className="text-slate-500 font-bold">)</span>
                        </p>
                        {(rd.job.selectedAircraft || []).length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {(rd.job.selectedAircraft || []).map((id) => (
                              <span key={id} className="text-[9px] bg-slate-800 text-slate-400 px-2 py-0.5 rounded-full font-mono">{id}</span>
                            ))}
                          </div>
                        )}
                        {rd.sprayRange?.payloadWarn && (
                          <p className="text-[9px] text-amber-400 font-black mt-1.5 flex items-center gap-1.5">
                            <AlertTriangle size={10} />
                            Payload reduction likely — ferry ~{rd.sprayRange.ferryBatteryPct}% of battery (loaded leg). Consider partial tank loads.
                          </p>
                        )}
                      </div>

                      {/* Status + actions column */}
                      <div className="flex flex-col gap-2 shrink-0 min-w-[140px]">
                        {crewSelect(rd.job)}
                        <select
                          className="bg-slate-950 border border-slate-700 text-slate-200 rounded-xl px-3 py-2 text-[10px] font-black uppercase tracking-widest outline-none focus:border-[#9cd33b]/60 cursor-pointer"
                          value={rd.job.status || 'Scheduled'}
                          onChange={(e) => {
                            const newStatus = e.target.value;
                            setWorkOrders((prev) => prev.map((w) => w.id === rd.job.id ? { ...w, status: newStatus } : w));
                            setRouteData((prev) => prev.map((r) => r.job.id === rd.job.id ? { ...r, job: { ...r.job, status: newStatus } } : r));
                            if (newStatus === 'Completed' && onComplete) {
                              onComplete({ ...rd.job, status: 'Completed' });
                            } else {
                              notify(`Status updated to ${newStatus}`, 'success');
                            }
                          }}
                        >
                          <option value="Pending">Pending</option>
                          <option value="Scheduled">Scheduled</option>
                          <option value="In Progress">In Progress</option>
                          <option value="Completed">Completed</option>
                          <option value="Cancelled">Cancelled</option>
                        </select>
                        <button
                          type="button"
                          disabled={rd.job.status === 'Completed'}
                          onClick={() => {
                            if (onComplete) onComplete({ ...rd.job, status: 'Completed' });
                          }}
                          className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest transition-colors ${rd.job.status === 'Completed' ? 'bg-slate-800 text-slate-500 cursor-default' : 'bg-[#9cd33b] text-[#020617] hover:bg-[#b5e85a]'}`}
                        >
                          <CheckCircle size={12} /> {rd.job.status === 'Completed' ? 'Completed ✓' : 'Mark Complete'}
                        </button>
                        <QuickDone job={rd.job} onDone={quickDone} />
                        {(() => {
                          const lat = getJobLat(rd.job, null);
                          const lon = getJobLon(rd.job, null);
                          if (lat == null || lon == null) return null;
                          const label = encodeURIComponent(rd.job.title || rd.job.customer || 'Field');
                          const url = `https://maps.apple.com/?ll=${lat},${lon}&q=${label}`;
                          return (
                            <a
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white transition-colors border border-slate-700"
                            >
                              <MapPin size={11} /> Apple Maps
                            </a>
                          );
                        })()}
                      </div>

                      {rd.error ? (
                        <div className="text-red-500 text-xs font-black uppercase flex items-center gap-2 bg-red-500/10 px-4 py-3 rounded-xl border border-red-500/20"><AlertTriangle size={14} /> {rd.error}</div>
                      ) : (
                        <div className="flex flex-wrap gap-3 shrink-0">
                          <div className={`flex items-center gap-2 px-4 py-3 rounded-xl text-xs font-black border ${isHot ? 'bg-red-500/10 text-red-500 border-red-500/30' : 'bg-slate-950 text-slate-300 border-slate-800'}`}>
                            <Thermometer size={14} className={isHot ? 'text-red-500' : 'text-amber-500'} /> {rd.temp}°F
                          </div>
                          <div className={`flex items-center gap-2 px-4 py-3 rounded-xl text-xs font-black border ${isHighWind ? 'bg-red-500/10 text-red-500 border-red-500/30' : 'bg-slate-950 text-slate-300 border-slate-800'}`}>
                            <Wind size={14} className={isHighWind ? 'text-red-500' : 'text-blue-400'} /> {rd.windSpeed} mph {rd.windDir}
                          </div>
                          <div className="flex items-center gap-2 px-4 py-3 rounded-xl text-xs font-black bg-slate-950 border border-slate-800 text-slate-300">
                            <Droplets size={14} className="text-blue-400" /> {rd.humidity}%
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
};

const jobHours = (job, fleet) => {
  const r = calcSprayRange(job, fleet);
  return (r.min + r.max) / 2;
};

// Geographic k-means split, then rebalance hours between the heaviest and lightest crew.
const splitIntoCrews = (jobs, requestedK, homeLat, homeLon, fleet) => {
  const result = {};
  if (jobs.length === 0) return result;
  const k = Math.max(1, Math.min(requestedK, jobs.length));
  const pts = jobs.map((j) => ({ id: j.id, lat: getJobLat(j, homeLat), lon: getJobLon(j, homeLon), hrs: jobHours(j, fleet) }));
  if (k === 1) { pts.forEach((p) => { result[p.id] = 0; }); return result; }
  const dist = (a, b) => getDistanceMiles(a.lat, a.lon, b.lat, b.lon);

  const centroids = [{ lat: pts[0].lat, lon: pts[0].lon }];
  while (centroids.length < k) {
    let best = pts[0];
    let bestD = -1;
    pts.forEach((p) => {
      const d = Math.min(...centroids.map((c) => dist(p, c)));
      if (d > bestD) { bestD = d; best = p; }
    });
    centroids.push({ lat: best.lat, lon: best.lon });
  }

  let groups = [];
  for (let iter = 0; iter < 10; iter++) {
    groups = Array.from({ length: k }, () => []);
    pts.forEach((p) => {
      let bi = 0;
      let bd = Infinity;
      centroids.forEach((c, i) => { const d = dist(p, c); if (d < bd) { bd = d; bi = i; } });
      groups[bi].push(p);
    });
    groups.forEach((g, i) => {
      if (g.length) centroids[i] = { lat: g.reduce((s, p) => s + p.lat, 0) / g.length, lon: g.reduce((s, p) => s + p.lon, 0) / g.length };
    });
  }

  const hoursOf = (g) => g.reduce((s, p) => s + p.hrs, 0);
  const meanHrs = pts.reduce((s, p) => s + p.hrs, 0) / k;
  for (let iter = 0; iter < 30; iter++) {
    const hs = groups.map(hoursOf);
    const hi = hs.indexOf(Math.max(...hs));
    const lo = hs.indexOf(Math.min(...hs));
    const gap = hs[hi] - hs[lo];
    if (hi === lo || groups[hi].length <= 1 || gap <= meanHrs * 0.5) break;
    const movable = groups[hi].filter((p) => p.hrs < gap).sort((a, b) => dist(a, centroids[lo]) - dist(b, centroids[lo]));
    if (movable.length === 0) break;
    groups[hi] = groups[hi].filter((p) => p !== movable[0]);
    groups[lo].push(movable[0]);
  }

  groups.forEach((g, i) => g.forEach((p) => { result[p.id] = i; }));
  return result;
};

const MAX_CREWS = 6;

const QuickDone = ({ job, onDone }) => {
  const [time, setTime] = useState(() => new Date().toTimeString().slice(0, 5));
  if (job.status === 'Completed') return null;
  return (
    <div className="flex items-center gap-1">
      <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="min-w-0 flex-1 bg-slate-950 border border-slate-700 text-slate-200 rounded-xl px-2 py-1.5 text-[10px] font-black outline-none focus:border-[#9cd33b]/60" />
      <button type="button" onClick={() => onDone(job, time)} className="px-2.5 py-2 rounded-xl bg-slate-800 text-slate-200 text-[9px] font-black uppercase tracking-widest hover:bg-slate-700 transition-colors shrink-0">Done at</button>
    </div>
  );
};

const SmartRouteTab = (props) => {
  const { workOrders, notify, defaultLat, defaultLon, fleet = [] } = props;
  const [targetDate, setTargetDate] = useState(new Date().toLocaleDateString('en-CA'));
  const [crewCount, setCrewCount] = useState(1);
  const [assign, setAssign] = useState({});
  const [crewDrones, setCrewDrones] = useState({});
  const [runTick, setRunTick] = useState(0);

  const homeLat = parseFloat(defaultLat) || US_CENTER_LAT;
  const homeLon = parseFloat(defaultLon) || US_CENTER_LON;
  const hasHomeBase = !!(parseFloat(defaultLat) && parseFloat(defaultLon));

  const dayJobs = useMemo(
    () => workOrders.filter((w) => w.isScheduled && w.date === targetDate && !!(w.finalLat || w.latDec || w.kmlData)),
    [workOrders, targetDate]
  );
  const unmappedCount = useMemo(
    () => workOrders.filter((w) => w.isScheduled && w.date === targetDate && !(w.finalLat || w.latDec || w.kmlData)).length,
    [workOrders, targetDate]
  );

  // Restore saved crew assignments when the date changes.
  useEffect(() => {
    const saved = {};
    const drones = {};
    let maxCrew = 0;
    dayJobs.forEach((j) => {
      if (j.routeDate === targetDate && Number.isInteger(j.routeCrew)) {
        saved[j.id] = j.routeCrew;
        maxCrew = Math.max(maxCrew, j.routeCrew);
        drones[j.routeCrew] = [...new Set([...(drones[j.routeCrew] || []), ...(j.selectedAircraft || [])])];
      }
    });
    setCrewCount(Math.min(MAX_CREWS, maxCrew + 1));
    setAssign(saved);
    setCrewDrones(drones);
  }, [targetDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const idsKey = dayJobs.map((j) => j.id).sort().join(',');
  const crewIdLists = useMemo(() => {
    const lists = Array.from({ length: crewCount }, () => []);
    dayJobs.forEach((j) => {
      const c = assign[j.id];
      lists[Number.isInteger(c) && c < crewCount ? c : 0].push(j.id);
    });
    return lists;
  }, [idsKey, assign, crewCount]); // eslint-disable-line react-hooks/exhaustive-deps

  const autoSplit = (count) => {
    setAssign(splitIntoCrews(dayJobs, count, homeLat, homeLon, fleet));
  };

  const handleCrewCount = (value) => {
    const n = Math.max(1, Math.min(MAX_CREWS, parseInt(value, 10) || 1));
    setCrewCount(n);
    autoSplit(n);
  };

  const patchAircraft = (jobIds, aircraft) => {
    if (!props.setWorkOrders || jobIds.length === 0) return;
    const idSet = new Set(jobIds);
    props.setWorkOrders((prev) => prev.map((w) => (idSet.has(w.id) ? { ...w, selectedAircraft: aircraft } : w)));
  };

  const toggleDrone = (crew, droneId) => {
    const current = crewDrones[crew] || [];
    const next = current.includes(droneId) ? current.filter((id) => id !== droneId) : [...current, droneId];
    setCrewDrones((prev) => ({ ...prev, [crew]: next }));
    patchAircraft(crewIdLists[crew] || [], next);
  };

  const moveJob = (jobId, crew) => {
    setAssign((prev) => ({ ...prev, [jobId]: crew }));
    if ((crewDrones[crew] || []).length > 0) patchAircraft([jobId], crewDrones[crew]);
  };

  const conflictDrones = useMemo(() => {
    const counts = {};
    crewIdLists.forEach((ids, k) => {
      if (ids.length === 0) return;
      (crewDrones[k] || []).forEach((d) => { counts[d] = (counts[d] || 0) + 1; });
    });
    return Object.keys(counts).filter((d) => counts[d] > 1);
  }, [crewIdLists, crewDrones]);

  return (
    <div className="space-y-8 animate-fade-in min-w-0">
      <Card className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 !p-6 border-[#9cd33b]/20">
        <div className="flex items-center gap-5 min-w-0 flex-1">
          <div className="p-4 bg-gradient-to-br from-[#9cd33b]/20 to-[#9cd33b]/5 border border-[#9cd33b]/30 rounded-[1.5rem] text-[#9cd33b] shrink-0 shadow-[0_0_15px_rgba(156,211,59,0.15)]">
            <Cloud size={28} />
          </div>
          <div className="min-w-0">
            <h2 className="text-xl font-black uppercase tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-slate-100 to-slate-400 truncate">Smart Weather Routing</h2>
            <p className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest mt-1 truncate">Multi-Crew Daily Plan</p>
          </div>
        </div>
      </Card>

      <div className={`flex items-center gap-3 px-5 py-3 rounded-2xl border text-xs font-black uppercase tracking-widest ${hasHomeBase ? 'bg-[#9cd33b]/5 border-[#9cd33b]/20 text-[#9cd33b]' : 'bg-amber-500/5 border-amber-500/20 text-amber-400'}`}>
        <Home size={14} />
        {hasHomeBase
          ? `Home Base: ${parseFloat(defaultLat).toFixed(4)}°, ${parseFloat(defaultLon).toFixed(4)}° — Routes start from this origin`
          : 'No home base set. Go to Settings → Company to set your base coordinates for accurate drive times.'}
      </div>

      <Card className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
          <Input label="Target Date" type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
          <Input label={`Crews (1-${MAX_CREWS})`} type="number" min="1" max={MAX_CREWS} value={crewCount} onChange={(e) => handleCrewCount(e.target.value)} />
          <Button variant="secondary" onClick={() => { autoSplit(crewCount); notify('Jobs split across crews by location.', 'success'); }} disabled={dayJobs.length === 0 || crewCount < 2} className="w-full h-[54px]">
            <Shuffle size={14} /> Auto-Split
          </Button>
          <Button onClick={() => setRunTick((t) => t + 1)} disabled={dayJobs.length === 0} className="w-full h-[54px]">
            Generate All Crews
          </Button>
        </div>
        {unmappedCount > 0 && (
          <p className="text-[10px] text-amber-400 font-bold">{unmappedCount} scheduled job{unmappedCount === 1 ? '' : 's'} on this date {unmappedCount === 1 ? 'has' : 'have'} no coordinates and {unmappedCount === 1 ? 'is' : 'are'} not routed. Add a location in Schedule.</p>
        )}
        <p className="text-[10px] text-slate-500">Generating a route saves each stop's ETA to its work order. The NOTAM tab builds your NOTAMs from those ETAs.</p>
      </Card>

      {crewIdLists.map((ids, k) => (
        <CrewRoute
          key={k}
          {...props}
          fleet={fleet}
          targetDate={targetDate}
          crewIdx={k}
          crewCount={crewCount}
          crewJobIds={ids}
          onMoveJob={moveJob}
          runTick={runTick}
          crewDrones={crewDrones[k] || []}
          onToggleDrone={toggleDrone}
          conflictDrones={conflictDrones}
        />
      ))}
    </div>
  );
};

export default SmartRouteTab;
