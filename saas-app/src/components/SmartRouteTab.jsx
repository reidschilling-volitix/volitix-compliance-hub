import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle, Clock, Cloud, Navigation, Pencil, Thermometer, Wind, Droplets, AlertTriangle, Home, MapPin, Shuffle, X } from 'lucide-react';
import { Button, Card, Input, tw } from './ui/components';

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

// Accurate spray duration using tank refill + battery swap stops
const calcSprayRange = (job, fleetArr) => {
  const acres = parseFloat(job.acres) || 0;
  const gpa = parseFloat(job.appRate) || 2;
  const tenderDistFt = parseFloat(job.tenderDistFt) || 150;

  if (!acres) return { min: 0.5, max: 1.0, stops: 0, totalStopTimeMins: 0, sprayMins: 0 };

  const selected = (fleetArr || []).filter((f) => (job.selectedAircraft || []).includes(f.id));

  // Base spray rate at actual GPA (manufacturer rate is at 2 GPA)
  const totalRateAcHr = selected.reduce((s, d) => {
    const rate = parseFloat(d.sprayRate) || 30;
    return s + rate * (2 / Math.max(gpa, 0.5));
  }, 0) || 30 * (2 / Math.max(gpa, 0.5));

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
  const fieldEfficiency  = FIELD_COMPLEXITY_PRESETS[complexityKey]?.efficiency ?? 0.75;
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

  const setupMins = 10;
  const totalMins = sprayMins + totalStopTimeMins + setupMins;
  const totalHrs  = totalMins / 60;

  return {
    min: parseFloat(Math.max(0.2, (totalHrs * 0.92)).toFixed(1)),
    max: parseFloat(Math.max(0.3, (totalHrs * 1.08)).toFixed(1)),
    stops,
    totalStopTimeMins: Math.round(totalStopTimeMins),
    avgStopTimeMins: stops > 0 ? Math.round(totalStopTimeMins / stops) : 0,
    sprayMins: Math.round(sprayMins),
    tankStops,
    batteryStops,
    payloadWarn,
    ferryBatteryPct,
    complexityKey,
    fieldEfficiency,
  };
};

// Real road-based drive time via OSRM (falls back to haversine estimate on error)
const getOsrmDrive = async (fromLat, fromLon, toLat, toLon) => {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${fromLon},${fromLat};${toLon},${toLat}?overview=false`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    const data = await res.json();
    if (data.code === 'Ok' && data.routes?.length > 0) {
      const r = data.routes[0];
      return {
        miles: (r.distance / 1609.344).toFixed(1),
        driveMins: Math.round(r.duration / 60),
      };
    }
  } catch (_) { /* fall through to straight-line fallback */ }
  // Fallback: straight-line at 45 mph
  const d = getDistanceMiles(fromLat, fromLon, toLat, toLon);
  return { miles: d.toFixed(1), driveMins: Math.round((d / 45) * 60) };
};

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

const SmartRouteTab = ({ workOrders, notify, defaultLat, defaultLon, fleet = [], setWorkOrders, onComplete }) => {
  const [targetDate, setTargetDate] = useState(new Date().toISOString().slice(0, 10));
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
      return !!(w.finalLat || w.latDec || w.kmlData);
    });
  }, [workOrders, targetDate]);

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
    const { complexityKey: kmlComplexity } = getKmlFieldInfo(job.kmlData, parseFloat(job.acres) || 0);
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

        // Drive — use cache
        const dKey = `${fromLat.toFixed(5)},${fromLon.toFixed(5)},${lat.toFixed(5)},${lon.toFixed(5)}`;
        let driveData = driveCache.current[dKey];
        if (!driveData) {
          driveData = await getOsrmDrive(fromLat, fromLon, lat, lon);
          driveCache.current[dKey] = driveData;
        }
        const transitHours = (driveData.driveMins / 60) + 0.25;
        currentTime += transitHours * 60 * 60 * 1000;

        const transitData = { miles: driveData.miles, driveMins: driveData.driveMins, fromHome: i === 0 };
        const sprayRange = calcSprayRange(job, fleet);
        const etaDt = new Date(currentTime);
        const etaHour = etaDt.getHours();
        const etaString = etaDt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const etaEndMin = new Date(currentTime + sprayRange.min * 3600000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const etaEndMax = new Date(currentTime + sprayRange.max * 3600000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        // Weather — use cache (whole-day hourly array)
        const wxKey = `${lat.toFixed(5)},${lon.toFixed(5)},${targetDate}`;
        let wxHourly = weatherCache.current[wxKey];
        if (!wxHourly) {
          const wxController = new AbortController();
          const wxTimer = setTimeout(() => wxController.abort(), 8000);
          const res = await fetch(
            `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&start_date=${targetDate}&end_date=${targetDate}&hourly=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto`,
            { signal: wxController.signal }
          );
          clearTimeout(wxTimer);
          const parsed = await res.json();
          if (parsed.hourly) {
            weatherCache.current[wxKey] = parsed.hourly;
            wxHourly = parsed.hourly;
          }
        }

        if (wxHourly && wxHourly.temperature_2m[etaHour] !== undefined) {
          const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
          let wd = wxHourly.wind_direction_10m[etaHour];
          const dirIdx = Math.round(((wd %= 360) < 0 ? wd + 360 : wd) / 45) % 8;
          newRouteData.push({
            job, eta: etaString,
            temp: wxHourly.temperature_2m[etaHour],
            humidity: wxHourly.relative_humidity_2m[etaHour],
            windSpeed: wxHourly.wind_speed_10m[etaHour],
            windDir: dirs[dirIdx],
            transit: transitData, sprayRange, etaEndMin, etaEndMax,
          });
        } else {
          newRouteData.push({ job, eta: etaString, transit: transitData, sprayRange, etaEndMin, etaEndMax, error: 'Forecast unavailable for this hour' });
        }

        const sprayHrs = (sprayRange.min + sprayRange.max) / 2;
        if (job.completedTime) {
          const [ch, cm] = job.completedTime.split(':').map(Number);
          const anchorDt = new Date(`${targetDate}T00:00:00`);
          anchorDt.setHours(ch, cm, 0, 0);
          currentTime = anchorDt.getTime();
        } else {
          currentTime += sprayHrs * 60 * 60 * 1000;
        }
      }

      setRouteData(newRouteData);
      routeGenerated.current = true;
      if (!silent) notify('Smart Route & Weather Generated', 'success');
    } catch (err) {
      if (!silent) notify('Failed to fetch route weather data.', 'error');
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [orderedJobs, startTime, targetDate, fleet, homeLat, homeLon, notify]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-recalculate silently after any change once route has been generated at least once
  useEffect(() => {
    if (!routeGenerated.current || orderedJobs.length === 0) return;
    const t = setTimeout(() => runCalculation({ silent: true }), 350);
    return () => clearTimeout(t);
  }, [orderedJobs, startTime, runCalculation]);


  return (
    <div className="space-y-8 animate-fade-in min-w-0">
      <Card className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 !p-6 border-[#9cd33b]/20">
        <div className="flex items-center gap-5 min-w-0 flex-1">
          <div className="p-4 bg-gradient-to-br from-[#9cd33b]/20 to-[#9cd33b]/5 border border-[#9cd33b]/30 rounded-[1.5rem] text-[#9cd33b] shrink-0 shadow-[0_0_15px_rgba(156,211,59,0.15)]">
            <Cloud size={28} />
          </div>
          <div className="min-w-0">
            <h2 className="text-xl font-black uppercase tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-slate-100 to-slate-400 truncate">Smart Weather Routing</h2>
            <p className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest mt-1 truncate">Predictive Environmental Analysis</p>
          </div>
        </div>
      </Card>

      {/* Home base indicator */}
      <div className={`flex items-center gap-3 px-5 py-3 rounded-2xl border text-xs font-black uppercase tracking-widest ${hasHomeBase ? 'bg-[#9cd33b]/5 border-[#9cd33b]/20 text-[#9cd33b]' : 'bg-amber-500/5 border-amber-500/20 text-amber-400'}`}>
        <Home size={14} />
        {hasHomeBase
          ? `Home Base: ${parseFloat(defaultLat).toFixed(4)}°, ${parseFloat(defaultLon).toFixed(4)}° — Route optimized from this origin`
          : 'No home base set. Go to Settings → Company to set your base coordinates for accurate drive times.'}
      </div>

      <Card className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-end">
          <Input label="Target Date" type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
          <Input label="Daily Start Time (Departure from Base)" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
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
                const distMiles = getDistanceMiles(fromLat, fromLon, jLat, jLon);
                const driveMins = Math.round((distMiles / 45) * 60);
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
                            <p className="text-[10px] text-slate-500 font-mono mt-1 truncate">{job.acres} AC | {job.appRate ? `${job.appRate} GPA` : '2 GPA (default)'} | {job.chemical}</p>
                        {/* Duration estimate with stops breakdown */}
                            {(() => {
                              const sr = calcSprayRange(job, fleet);
                              return (
                                <>
                                  <p className="text-[10px] text-[#9cd33b] font-black mt-1 flex items-center gap-1.5 flex-wrap">
                                    <Clock size={10} /> Est. {sr.min.toFixed(1)}–{sr.max.toFixed(1)} hrs on-site
                                    {sr.stops > 0 && (
                                      <span className="text-slate-500 font-bold">({sr.stops} stop{sr.stops > 1 ? 's' : ''} · {sr.totalStopTimeMins} min total)</span>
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
                            <button type="button" onClick={saveJobEdit} className="ml-auto px-4 py-2 rounded-xl bg-[#9cd33b] text-[#020617] text-[9px] font-black uppercase tracking-widest hover:bg-[#b5e85a] transition-colors">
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
                        <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-1 truncate">{rd.job.customer} | {rd.job.acres} AC</p>
                        <p className="text-[10px] text-[#9cd33b] font-black mt-1.5 flex items-center gap-1.5 flex-wrap">
                          <Clock size={10} /> Done ~{rd.etaEndMin}{rd.etaEndMax && rd.etaEndMax !== rd.etaEndMin ? `–${rd.etaEndMax}` : ''}
                          <span className="text-slate-500 font-bold">({rd.sprayRange?.min?.toFixed(1)}–{rd.sprayRange?.max?.toFixed(1)} hrs</span>
                          {rd.sprayRange?.stops > 0 && (
                            <span className="text-slate-500 font-bold">&bull; {rd.sprayRange.stops} stop{rd.sprayRange.stops > 1 ? 's' : ''} · {rd.sprayRange.totalStopTimeMins} min total</span>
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
                        {(() => {
                          const lat = getLatDec(rd.job);
                          const lon = getLonDec(rd.job);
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

export default SmartRouteTab;
