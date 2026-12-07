import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, CloudSun, Plus, GripVertical, CheckCircle2, Globe, Map, MapPin, ChevronLeft, ChevronRight, X, Clock, LayoutDashboard, Download, Pencil, Trash2, Layers, Undo2, Redo2, Eye } from 'lucide-react';
import { Button, Card, CustomerSelect, FormCard, Input, Select, tw } from './ui/components';
import FieldMapper from './FieldMapper';
import WorkOrderViewModal from './WorkOrderViewModal';
import NotamCoverageBadge from './NotamCoverageBadge';
import L from 'leaflet';
import { haversineDist, polygonAreaSqM, getJobAcres } from '../utils/geometry';

const formatPhone = (value) => {
  const digits = value.replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
};


const defaultField = {
  id: `field-${Date.now()}-${Math.floor(Math.random()*1000)}`,
  acres: '',
  products: [''],
  appRate: '',
  kmlData: null,
  kmlFileName: '',
  coordType: 'Decimal',
  latDec: '',
  lonDec: '',
  latDecDir: 'N',
  lonDecDir: 'W',
  latDMS: { d: '', m: '', s: '', dir: 'N' },
  lonDMS: { d: '', m: '', s: '', dir: 'W' },
  finalLat: '',
  finalLon: '',
  accessLat: '',
  accessLon: '',
};

const defaultWorkOrderState = {
  id: '',
  title: '',
  customer: '',
  date: '',
  sprayWindowStart: '',
  sprayWindowEnd: '',
  fields: [
    { ...defaultField, id: 'field-1' }
  ],
  selectedAircraft: [],
  status: 'Pending Dispatch',
  isScheduled: false,
  estHoursMin: '1.0',
  estHoursMax: '2.0',
  // recurrence: 'none',
  // recurrenceEnd: '',
};

const analyzeKmlShape = (kml) => {
  if (!kml || typeof kml !== 'string') return { shapeMultiplier: 1.0, fieldCount: 0, detail: '' };

  // Extract all coordinate blocks
  const blocks = [...kml.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
  if (blocks.length === 0) return { shapeMultiplier: 1.0, fieldCount: 0, detail: '' };

  const polygons = blocks.map((m) => {
    const raw = (m[1] || '').trim();
    return raw.split(/\s+/).map((pair) => {
      const [lonS, latS] = pair.split(',');
      const lat = parseFloat(latS);
      const lon = parseFloat(lonS);
      return (!isNaN(lat) && !isNaN(lon)) ? [lat, lon] : null;
    }).filter(Boolean);
  }).filter((pts) => pts.length >= 3);

  if (polygons.length === 0) return { shapeMultiplier: 1.0, fieldCount: 0, detail: '' };

  let worstEfficiency = 0;
  const details = [];

  polygons.forEach((pts, idx) => {
    // Polygon perimeter
    let perimeter = 0;
    for (let i = 0; i < pts.length; i++) {
      perimeter += haversineDist(pts[i], pts[(i + 1) % pts.length]);
    }

    // Polygon area
    const areaSqM = polygonAreaSqM(pts);
    const areaAcres = areaSqM / 4046.86;

    // Bounding box
    const lats = pts.map((p) => p[0]);
    const lons = pts.map((p) => p[1]);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLon = Math.min(...lons), maxLon = Math.max(...lons);
    const bboxW = haversineDist([minLat, minLon], [minLat, maxLon]);
    const bboxH = haversineDist([minLat, minLon], [maxLat, minLon]);
    const bboxArea = bboxW * bboxH;

    // Metrics
    const fillRatio = bboxArea > 0 ? Math.min(1, areaSqM / bboxArea) : 1; // 1.0 = perfect rectangle
    const aspect = bboxW > 0 && bboxH > 0 ? Math.max(bboxW, bboxH) / Math.min(bboxW, bboxH) : 1; // 1.0 = square
    const compactness = perimeter > 0 ? (4 * Math.PI * areaSqM) / (perimeter * perimeter) : 1; // 1.0 = circle, ~0.78 = square
    const vertexCount = pts.length;

    // Efficiency score: 0 (perfect) to 1+ (very irregular)
    let irregularity = 0;

    // Fill ratio penalty: perfect rect = ~1.0 â†’ 0 penalty; L-shape ~0.5 â†’ big penalty
    irregularity += Math.max(0, (1 - fillRatio)) * 0.35;

    // Aspect ratio penalty: very long narrow fields need more turns at ends
    if (aspect > 4) irregularity += 0.15;
    else if (aspect > 2.5) irregularity += 0.08;

    // Compactness penalty: low compactness = jagged/irregular
    irregularity += Math.max(0, (0.78 - compactness)) * 0.4;

    const label = polygons.length > 1 ? `Field ${idx + 1}` : 'Field';
    details.push(`${label}: fill ${(fillRatio * 100).toFixed(0)}%, aspect ${aspect.toFixed(1)}:1, ${vertexCount} vertices`);
    worstEfficiency = Math.max(worstEfficiency, irregularity);
  });

  // Total acreage from polygon geometry
  const totalAcres = polygons.reduce((sum, pts) => sum + polygonAreaSqM(pts) / 4046.86, 0);

  // Multi-field ferry penalty: each additional field adds ferry time
  const ferryPenalty = polygons.length > 1 ? (polygons.length - 1) * 0.1 : 0;

  // Final multiplier: 1.0 (perfect rectangle) up to ~1.6 (very irregular multi-field)
  const shapeMultiplier = 1.0 + worstEfficiency + ferryPenalty;

  return {
    shapeMultiplier: Math.min(1.7, shapeMultiplier),
    fieldCount: polygons.length,
    detail: details.join(' | '),
    totalAcres: parseFloat(totalAcres.toFixed(2))
  };
};

const calculateEstimate = (acresStr, aircraftArr, kml, appRateStr) => {
  const acres = parseFloat(acresStr) || 0;
  if (!acres) {
    return { min: '0.5', max: '1.0', shapeDetail: '' };
  }

  // Sum spray rates from fleet objects (ac/hr per drone)
  let totalAcresPerHour = 0;
  aircraftArr.forEach((drone) => {
    const rate = drone?.sprayRate ? parseFloat(drone.sprayRate) : 30;
    totalAcresPerHour += rate;
  });
  if (!totalAcresPerHour) totalAcresPerHour = 30;

  // GPA adjustment: higher GPA means more refills/slower passes
  const gpa = parseFloat(appRateStr) || 2;
  const gpaMultiplier = Math.max(0.8, 1 + (gpa - 2) * 0.08);

  // Base hours = acres / throughput, adjusted for GPA + 10min setup
  let baseHours = (acres / totalAcresPerHour) * gpaMultiplier + 0.17;

  // Hazard keywords from KML text (only when hazards actually found)
  let hazardMultiplier = 1.0;
  if (kml) {
    const kmlLower = (kml || '').toLowerCase();
    if (kmlLower.includes('power') || kmlLower.includes('line')) hazardMultiplier += 0.15;
    if (kmlLower.includes('tree') || kmlLower.includes('obstacle') || kmlLower.includes('house')) hazardMultiplier += 0.1;
  }

  // Shape-based efficiency from polygon geometry
  const { shapeMultiplier, fieldCount, detail } = analyzeKmlShape(kml);

  const adjustedHours = baseHours * hazardMultiplier * shapeMultiplier;
  return {
    min: Math.max(0.2, (adjustedHours * 0.9)).toFixed(1),
    max: Math.max(0.3, (adjustedHours * 1.15)).toFixed(1),
    shapeDetail: detail,
    shapeMultiplier: shapeMultiplier.toFixed(2),
    fieldCount
  };
};

const parseKmlCoordinates = (kml) => {
  if (!kml || typeof kml !== 'string') return null;
  const matches = [...kml.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
  if (matches.length === 0) return null;
  const allPts = [];
  matches.forEach((m) => {
    (m[1] || '').trim().split(/\s+/).forEach((pair) => {
      const [lonS, latS] = pair.split(',');
      const lat = parseFloat(latS);
      const lon = parseFloat(lonS);
      if (!isNaN(lat) && !isNaN(lon)) allPts.push({ lat, lon });
    });
  });
  if (allPts.length === 0) return null;
  const avgLat = allPts.reduce((s, p) => s + p.lat, 0) / allPts.length;
  const avgLon = allPts.reduce((s, p) => s + p.lon, 0) / allPts.length;
  return { lat: avgLat.toFixed(6), lon: avgLon.toFixed(6) };
};

const extractKmlLatLngGroups = (kml) => {
  if (!kml || typeof kml !== 'string') return [];
  const matches = [...kml.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
  return matches
    .map((m) => (m[1] || '').trim())
    .filter(Boolean)
    .map((block) => block
      .split(/\s+/)
      .map((pair) => {
        const [lonStr, latStr] = pair.split(',');
        const lat = parseFloat(latStr);
        const lon = parseFloat(lonStr);
        if (isNaN(lat) || isNaN(lon)) return null;
        return [lat, lon];
      })
      .filter(Boolean))
    .filter((group) => group.length > 1);
};

const InlineCustomerForm = ({ data, setData, onClose, onSave }) => (
  <div className="p-6 bg-slate-950 border border-[#9cd33b]/50 rounded-2xl space-y-4 min-w-0 mt-2">
    <div className="flex justify-between items-center border-b border-slate-800 pb-4 mb-2">
      <span className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest truncate pr-2">New Customer Profile</span>
      <Button variant="secondary" onClick={onClose} className="py-2 px-3 shrink-0"><X size={14}/></Button>
    </div>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <Input label="Company/Farm Name" value={data.name} onChange={(e) => setData({ ...data, name: e.target.value })} required />
      <Input label="Contact Name" value={data.contactName} onChange={(e) => setData({ ...data, contactName: e.target.value })} />
      <Input label="Email" type="email" value={data.email || ''} onChange={(e) => setData({ ...data, email: e.target.value })} />
      <Input label="Phone" type="tel" placeholder="(555) 123-4567" value={data.phone || ''} onChange={(e) => setData({ ...data, phone: formatPhone(e.target.value) })} />
      <Input label="Address" value={data.address || ''} onChange={(e) => setData({ ...data, address: e.target.value })} />
      <Input label="City" value={data.city || ''} onChange={(e) => setData({ ...data, city: e.target.value })} />
      <Input label="State" value={data.state || ''} onChange={(e) => setData({ ...data, state: e.target.value })} />
      <Input label="Zip" value={data.zip || ''} onChange={(e) => setData({ ...data, zip: e.target.value })} />
    </div>
    <Button onClick={onSave} className="w-full mt-2">Save Customer</Button>
  </div>
);

const PESTICIDE_TYPES = ['Fungicide','Herbicide','Insecticide','Miticide','Nematicide','Plant Growth Regulator','Rodenticide','Other'];

const InlineProductForm = ({ data, setData, onClose, onSave }) => (
  <div className="p-6 bg-slate-950 border border-[#9cd33b]/50 rounded-2xl space-y-4 min-w-0 mt-2">
    <div className="flex justify-between items-center border-b border-slate-800 pb-4 mb-2">
      <span className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest truncate pr-2">New Product Profile</span>
      <Button variant="secondary" onClick={onClose} className="py-2 px-3 shrink-0"><X size={14}/></Button>
    </div>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <Input label="Chemical Name" value={data.name} onChange={(e) => setData({ ...data, name: e.target.value })} required className="md:col-span-2" />
      <div className="space-y-2 min-w-0 group md:col-span-2">
        <label className={tw.label}>Pesticide Type</label>
        <select className={tw.input} value={data.pesticideType || ''} onChange={(e) => setData({ ...data, pesticideType: e.target.value })}>
          <option value="">— Select Type —</option>
          {PESTICIDE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>
      <Input label="Default Rate" type="number" step="any" value={data.defaultRate} onChange={(e) => setData({ ...data, defaultRate: e.target.value })} required rightElement={<span className="text-[9px] text-slate-500 font-black">oz/ac</span>} />
      <Input label="Current Inventory" type="number" step="any" value={data.inventory || ''} onChange={(e) => setData({ ...data, inventory: e.target.value })} rightElement={<span className="text-[9px] text-slate-500 font-black">Gal</span>} />
    </div>
    <Button onClick={onSave} className="w-full mt-2">Save Product</Button>
  </div>
);

const computeFinalCoords = (latDec, latDecDir, lonDec, lonDecDir, latDMS, lonDMS, coordType) => {
  if (coordType === 'Decimal') {
    const lat = parseFloat(latDec);
    const lon = parseFloat(lonDec);
    if (isNaN(lat) || isNaN(lon)) return { finalLat: '', finalLon: '' };
    return {
      finalLat: String(latDecDir === 'S' ? -Math.abs(lat) : Math.abs(lat)),
      finalLon: String(lonDecDir === 'W' ? -Math.abs(lon) : Math.abs(lon)),
    };
  }
  const dmsToDecStr = (dms, isNeg) => {
    const d = parseFloat(dms?.d) || 0;
    const m = parseFloat(dms?.m) || 0;
    const s = parseFloat(dms?.s) || 0;
    const val = d + m / 60 + s / 3600;
    return isNaN(val) ? '' : String(isNeg ? -val : val);
  };
  return {
    finalLat: dmsToDecStr(latDMS, latDMS?.dir === 'S'),
    finalLon: dmsToDecStr(lonDMS, lonDMS?.dir === 'W'),
  };
};

const GeoAndKmlInput = ({ state, setState, notify, kmlRef, workOrders, defaultLat, defaultLon }) => {
  const [pasteVal, setPasteVal] = useState('');
  const [parsedSuccess, setParsedSuccess] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [showFieldMapper, setShowFieldMapper] = useState(false);

  const handleKml = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const kmlText = ev.target.result;
      const coords = parseKmlCoordinates(kmlText);
      const shape = analyzeKmlShape(kmlText);
      const kmlAcres = shape.totalAcres || 0;
      const acresForEst = kmlAcres > 0 ? String(kmlAcres) : state.acres;
      const est = calculateEstimate(acresForEst, fleet.filter((f) => (state.selectedAircraft || []).includes(f.id)), kmlText, state.appRate);
      setState((prev) => ({
        ...prev,
        kmlData: kmlText,
        kmlFileName: file.name,
        finalLat: coords?.lat || prev.finalLat,
        finalLon: coords?.lon || prev.finalLon,
        estHoursMin: est.min,
        estHoursMax: est.max,
        ...(kmlAcres > 0 ? { acres: String(kmlAcres) } : {}),
      }));
      const acreMsg = kmlAcres > 0 ? ` ${kmlAcres} acres detected.` : '';
      notify(`KML route attached.${acreMsg} Estimate adjusted for field shape.`, 'success');
    };
    reader.readAsText(file);
  };

  const handlePaste = (e) => {
    const val = e.target.value;
    setPasteVal(val);
    const str = val.trim().toUpperCase();
    const dmsRegex = /(\d+)[^\d]+(\d+)[^\d]+([\d.]+)[^\dNS]*([NS])[^\d]*(\d+)[^\d]+(\d+)[^\d]+([\d.]+)[^\dEW]*([EW])/;
    const dmsMatch = str.match(dmsRegex);
    if (dmsMatch) {
      const latDecVal = (parseInt(dmsMatch[1]) + parseInt(dmsMatch[2]) / 60 + parseFloat(dmsMatch[3]) / 3600).toFixed(6);
      const lonDecVal = (parseInt(dmsMatch[5]) + parseInt(dmsMatch[6]) / 60 + parseFloat(dmsMatch[7]) / 3600).toFixed(6);
      const newLatDMS = { d: dmsMatch[1], m: dmsMatch[2], s: dmsMatch[3], dir: dmsMatch[4] };
      const newLonDMS = { d: dmsMatch[5], m: dmsMatch[6], s: dmsMatch[7], dir: dmsMatch[8] };
      const coords = computeFinalCoords(latDecVal, dmsMatch[4], lonDecVal, dmsMatch[8], newLatDMS, newLonDMS, 'DMS');
      setState((prev) => ({ ...prev, coordType: 'DMS', latDMS: newLatDMS, lonDMS: newLonDMS, latDec: latDecVal, latDecDir: dmsMatch[4], lonDec: lonDecVal, lonDecDir: dmsMatch[8], ...coords }));
      setParsedSuccess(true);
      setTimeout(() => setParsedSuccess(false), 3000);
      return;
    }
    const decRegex = /([+-]?\d+\.\d+)[,\s]+([+-]?\d+\.\d+)/;
    const decMatch = str.match(decRegex);
    if (decMatch) {
      const lat = parseFloat(decMatch[1]);
      const lon = parseFloat(decMatch[2]);
      const decToDms = (deg, isLon) => {
        const abs = Math.abs(deg);
        const d = Math.floor(abs);
        const m = Math.floor((abs - d) * 60);
        const s = ((abs - d - m / 60) * 3600).toFixed(2);
        const dir = isLon ? (deg >= 0 ? 'E' : 'W') : (deg >= 0 ? 'N' : 'S');
        return { d: d.toString(), m: m.toString(), s: s.toString(), dir };
      };
      const newLatDec = Math.abs(lat).toFixed(6);
      const newLatDecDir = lat >= 0 ? 'N' : 'S';
      const newLonDec = Math.abs(lon).toFixed(6);
      const newLonDecDir = lon >= 0 ? 'E' : 'W';
      const newLatDMS = decToDms(lat, false);
      const newLonDMS = decToDms(lon, true);
      const coords = computeFinalCoords(newLatDec, newLatDecDir, newLonDec, newLonDecDir, newLatDMS, newLonDMS, 'Decimal');
      setState((prev) => ({ ...prev, coordType: 'Decimal', latDec: newLatDec, latDecDir: newLatDecDir, lonDec: newLonDec, lonDecDir: newLonDecDir, latDMS: newLatDMS, lonDMS: newLonDMS, ...coords }));
      setParsedSuccess(true);
      setTimeout(() => setParsedSuccess(false), 3000);
    }
  };

  return (
    <div className="bg-slate-950 p-6 rounded-3xl border border-slate-800 space-y-6 min-w-0 md:col-span-2">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 border-b border-slate-800 pb-4">
        <span className="text-[10px] font-black uppercase text-[#9cd33b] tracking-widest">Geolocation</span>
        <select
          className={tw.input + ' w-full sm:w-auto'}
          value={state.coordType}
          onChange={(e) => setState({ ...state, coordType: e.target.value })}
        >
          <option value="Decimal">Decimal Degrees</option>
          <option value="DMS">DMS (Deg/Min/Sec)</option>
        </select>
      </div>

      <div className="space-y-2">
        <label className={tw.label}>Quick Paste (Google Earth / Decimals)</label>
        <input
          type="text"
          placeholder={`e.g. 38°31'49.64"N 90°14'13.92"W`}
          className={tw.input}
          value={pasteVal}
          onChange={handlePaste}
        />
        {parsedSuccess && <p className="text-[9px] text-[#9cd33b] font-black uppercase tracking-widest pl-1 mt-2">Parsed successfully!</p>}
      </div>

      {state.coordType === 'Decimal' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
          <div className="space-y-2">
            <label className={tw.label}>Latitude</label>
            <div className="flex gap-2">
              <input
                type="number" step="any" className={tw.input}
                value={state.latDec || ''}
                onChange={(e) => {
                  const coords = computeFinalCoords(e.target.value, state.latDecDir, state.lonDec, state.lonDecDir, state.latDMS, state.lonDMS, 'Decimal');
                  setState({ ...state, latDec: e.target.value, ...coords });
                }}
              />
              <select
                className={tw.input + ' w-auto'}
                value={state.latDecDir || 'N'}
                onChange={(e) => {
                  const coords = computeFinalCoords(state.latDec, e.target.value, state.lonDec, state.lonDecDir, state.latDMS, state.lonDMS, 'Decimal');
                  setState({ ...state, latDecDir: e.target.value, ...coords });
                }}
              >
                <option value="N">N</option>
                <option value="S">S</option>
              </select>
            </div>
          </div>
          <div className="space-y-2">
            <label className={tw.label}>Longitude</label>
            <div className="flex gap-2">
              <input
                type="number" step="any" className={tw.input}
                value={state.lonDec || ''}
                onChange={(e) => {
                  const coords = computeFinalCoords(state.latDec, state.latDecDir, e.target.value, state.lonDecDir, state.latDMS, state.lonDMS, 'Decimal');
                  setState({ ...state, lonDec: e.target.value, ...coords });
                }}
              />
              <select
                className={tw.input + ' w-auto'}
                value={state.lonDecDir || 'W'}
                onChange={(e) => {
                  const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, e.target.value, state.latDMS, state.lonDMS, 'Decimal');
                  setState({ ...state, lonDecDir: e.target.value, ...coords });
                }}
              >
                <option value="W">W</option>
                <option value="E">E</option>
              </select>
            </div>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          <div className="space-y-2">
            <label className={tw.label}>Latitude (D/M/S)</label>
            <div className="grid grid-cols-4 gap-2">
              <input type="number" className={tw.input + ' text-center'} placeholder="Deg" value={state.latDMS?.d || ''}
                onChange={(e) => { const dms = { ...state.latDMS, d: e.target.value }; const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, state.lonDecDir, dms, state.lonDMS, 'DMS'); setState({ ...state, latDMS: dms, ...coords }); }} />
              <input type="number" className={tw.input + ' text-center'} placeholder="Min" value={state.latDMS?.m || ''}
                onChange={(e) => { const dms = { ...state.latDMS, m: e.target.value }; const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, state.lonDecDir, dms, state.lonDMS, 'DMS'); setState({ ...state, latDMS: dms, ...coords }); }} />
              <input type="number" className={tw.input + ' text-center'} placeholder="Sec" value={state.latDMS?.s || ''}
                onChange={(e) => { const dms = { ...state.latDMS, s: e.target.value }; const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, state.lonDecDir, dms, state.lonDMS, 'DMS'); setState({ ...state, latDMS: dms, ...coords }); }} />
              <select className={tw.input + ' text-center font-bold'} value={state.latDMS?.dir || 'N'}
                onChange={(e) => { const dms = { ...state.latDMS, dir: e.target.value }; const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, state.lonDecDir, dms, state.lonDMS, 'DMS'); setState({ ...state, latDMS: dms, ...coords }); }}>
                <option>N</option><option>S</option>
              </select>
            </div>
          </div>
          <div className="space-y-2">
            <label className={tw.label}>Longitude (D/M/S)</label>
            <div className="grid grid-cols-4 gap-2">
              <input type="number" className={tw.input + ' text-center'} placeholder="Deg" value={state.lonDMS?.d || ''}
                onChange={(e) => { const dms = { ...state.lonDMS, d: e.target.value }; const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, state.lonDecDir, state.latDMS, dms, 'DMS'); setState({ ...state, lonDMS: dms, ...coords }); }} />
              <input type="number" className={tw.input + ' text-center'} placeholder="Min" value={state.lonDMS?.m || ''}
                onChange={(e) => { const dms = { ...state.lonDMS, m: e.target.value }; const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, state.lonDecDir, state.latDMS, dms, 'DMS'); setState({ ...state, lonDMS: dms, ...coords }); }} />
              <input type="number" className={tw.input + ' text-center'} placeholder="Sec" value={state.lonDMS?.s || ''}
                onChange={(e) => { const dms = { ...state.lonDMS, s: e.target.value }; const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, state.lonDecDir, state.latDMS, dms, 'DMS'); setState({ ...state, lonDMS: dms, ...coords }); }} />
              <select className={tw.input + ' text-center font-bold'} value={state.lonDMS?.dir || 'W'}
                onChange={(e) => { const dms = { ...state.lonDMS, dir: e.target.value }; const coords = computeFinalCoords(state.latDec, state.latDecDir, state.lonDec, state.lonDecDir, state.latDMS, dms, 'DMS'); setState({ ...state, lonDMS: dms, ...coords }); }}>
                <option>W</option><option>E</option>
              </select>
            </div>
          </div>
        </div>
      )}

      <div className="pt-4 border-t border-slate-800">
        <label className={tw.label + ' mb-2 block'}>Field Boundary Configuration</label>
        <div
          className={`flex flex-col sm:flex-row gap-4 mt-2 p-4 rounded-[2rem] border-2 border-dashed transition-all duration-300 ${isDragging ? 'border-[#9cd33b] bg-[#9cd33b]/10 scale-[1.02]' : 'border-transparent bg-slate-900/30'}`}
          onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
          onDragLeave={(e) => { e.preventDefault(); setIsDragging(false); }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file?.name.toLowerCase().endsWith('.kml')) {
              handleKml({ target: { files: [file] } });
            } else if (notify) {
              notify('Please drop a valid .KML file', 'error');
            }
          }}
        >
          <a
            href="https://earth.google.com/web/"
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 px-4 py-4 rounded-2xl bg-blue-500/10 text-blue-400 border border-blue-500/30 text-[10px] font-black uppercase tracking-widest flex justify-center items-center gap-2 hover:bg-blue-500/20 transition-colors no-underline"
          >
            <Globe size={16} />
            Open Google Earth
          </a>
          <button
            type="button"
            onClick={() => setShowFieldMapper(true)}
            className="flex-1 px-4 py-4 rounded-2xl bg-[#9cd33b]/10 text-[#9cd33b] border border-[#9cd33b]/30 text-[10px] font-black uppercase tracking-widest flex justify-center items-center gap-2 hover:bg-[#9cd33b]/20 transition-colors"
          >
            <Map size={16} />
            Draw on Map
          </button>
          <button
            type="button"
            onClick={() => kmlRef?.current?.click()}
            className="flex-1 px-4 py-4 rounded-2xl bg-slate-900 border border-slate-800 text-slate-200 font-black uppercase tracking-widest text-[10px]"
          >
            Attach KML
          </button>
          <input ref={kmlRef} type="file" accept=".kml" className="hidden" onChange={handleKml} />
          {state.kmlFileName && (
            <span className="text-[10px] uppercase tracking-widest text-[#9cd33b] font-black self-center">{state.kmlFileName}</span>
          )}
        </div>
      </div>
      <FieldMapper
        open={showFieldMapper}
        onClose={() => setShowFieldMapper(false)}
        initialLat={state.finalLat || defaultLat}
        initialLon={state.finalLon || defaultLon}
        initialKml={state.kmlData}
        workOrders={workOrders}
        onApply={(data) => {
          setState((prev) => ({
            ...prev,
            kmlData: data.kmlData,
            kmlFileName: data.kmlFileName,
            finalLat: data.finalLat,
            finalLon: data.finalLon,
            latDec: data.finalLat,
            lonDec: data.finalLon,
            acres: String(data.acres),
          }));
          if (notify) notify(`Field boundary applied - ${data.acres} acres`, 'success');
        }}
      />
    </div>
  );
};

const StatsRow = ({ stats }) => (
  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
    <Card className="p-4">
      <p className="text-[9px] uppercase tracking-widest text-slate-400">Unscheduled</p>
      <p className="text-3xl font-black text-amber-500">{stats.unscheduled}</p>
    </Card>
    <Card className="p-4">
      <p className="text-[9px] uppercase tracking-widest text-slate-400">This Week</p>
      <p className="text-3xl font-black text-slate-100">{stats.thisWeekCount}</p>
    </Card>
    <Card className="p-4">
      <p className="text-[9px] uppercase tracking-widest text-slate-400">Active Jobs</p>
      <p className="text-3xl font-black text-blue-400">{stats.activeCount}</p>
    </Card>
    <Card className="p-4">
      <p className="text-[9px] uppercase tracking-widest text-slate-400">Scheduled Acres</p>
      <p className="text-3xl font-black text-slate-200">{Number(stats.schedAcres).toFixed(2)}</p>
    </Card>
  </div>
)

function ScheduleTab(props) {
    const { workOrders, setWorkOrders, customers, products, fleet, notify, onAddCustomer, onAddProduct, onLogMission, userRole, defaultLat, defaultLon, notams, tzOffset } = props;
    const canAssignAircraft = userRole !== 'Dispatcher';

    // Backup for editing job
    const [backupJob, setBackupJob] = useState(null);
    // Local state for the work order form
    const [state, setState] = useState(defaultWorkOrderState);
    const [isEditing, setIsEditing] = useState(false);
    const [calendarBaseDate, setCalendarBaseDate] = useState(new Date());
    const [selectedMapJob, setSelectedMapJob] = useState(null);
    const [viewMode, setViewMode] = useState('calendar');
    const [inlineCustomer, setInlineCustomer] = useState(false);
    const [newCustData, setNewCustData] = useState({ name: '', contactName: '', email: '', phone: '', address: '', city: '', state: '', zip: '' });
    const [weatherCache] = useState({});
    const kmlRef = useRef(null);

    // Auto-save form draft to localStorage while editing — protects against accidental navigation
    useEffect(() => {
      if (!isEditing) return;
      try {
        localStorage.setItem('sprayops-wo-draft', JSON.stringify({ state, isEditing: true, savedAt: new Date().toISOString() }));
      } catch (_) {}
    }, [state, isEditing]);

    // On mount, offer to restore an unsaved draft if one exists
    const [draftRestored, setDraftRestored] = useState(false);
    useEffect(() => {
      if (draftRestored) return;
      setDraftRestored(true);
      try {
        const raw = localStorage.getItem('sprayops-wo-draft');
        if (!raw) return;
        const { state: draftState, savedAt } = JSON.parse(raw);
        if (!draftState?.title && !draftState?.customer) return;
        const when = new Date(savedAt).toLocaleTimeString();
        if (window.confirm(`You have an unsaved work order draft from ${when}. Restore it?`)) {
          setState(draftState);
          setIsEditing(true);
        } else {
          localStorage.removeItem('sprayops-wo-draft');
        }
      } catch (_) { try { localStorage.removeItem('sprayops-wo-draft'); } catch (__) {} }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);



const getStatusColor = (status) => {
  switch (status) {
    case 'Pending Dispatch':
      return 'bg-slate-800/80 text-slate-300 border-slate-700';
    case 'Scheduled':
      return 'bg-[#9cd33b]/10 text-[#9cd33b] border-[#9cd33b]/20';
    case 'In Progress':
      return 'bg-blue-500/10 text-blue-400 border-blue-500/20';
    case 'Paused (Weather Hold)':
      return 'bg-amber-500/10 text-amber-400 border-amber-500/20';
    case 'Completed':
      return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
    default:
      return 'bg-slate-800/80 text-slate-300 border-slate-700';
  }
};


const WeatherBadge = ({ date }) => {
    const wx = weatherCache[date];
    if (!wx) return null;
    const colors = { green: 'text-emerald-400', yellow: 'text-amber-400', red: 'text-red-400' };
    const bg = { green: 'bg-emerald-500/10', yellow: 'bg-amber-500/10', red: 'bg-red-500/10' };
    return (
      <div className={`flex items-center gap-1 text-[8px] font-black uppercase tracking-widest mt-1 px-1.5 py-0.5 rounded-full ${bg[wx.grade]} ${colors[wx.grade]}`}>
        <CloudSun size={8} /> {wx.wind}mph {wx.rain}%
      </div>
    );
  };

  const weekDays = useMemo(() => {
    const start = new Date(calendarBaseDate);
    start.setDate(calendarBaseDate.getDate() - calendarBaseDate.getDay());
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [calendarBaseDate]);

  const scheduleStats = useMemo(() => {
    const endOfWeek = new Date(weekDays[0]);
    endOfWeek.setDate(weekDays[0].getDate() + 6);
    return {
      unscheduled: workOrders.filter((w) => w.status === 'Pending Dispatch' || w.status === 'Pending').length,
      unscheduledJobs: workOrders.filter((w) => w.status === 'Pending Dispatch' || w.status === 'Pending'),
      thisWeekCount: workOrders.filter((w) => w.isScheduled && new Date(w.date) >= weekDays[0] && new Date(w.date) <= endOfWeek).length,
      activeCount: workOrders.filter((w) => w.status === 'Scheduled' || w.status === 'In Progress').length,
      schedAcres: workOrders.filter((w) => w.status === 'Scheduled' || w.status === 'In Progress').reduce((a, w) => a + getJobAcres(w), 0)
    };
  }, [workOrders, weekDays]);

  const formatMonthDay = (date) => date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const calendarDateRange = `${formatMonthDay(weekDays[0])} - ${formatMonthDay(weekDays[6])}, ${weekDays[6].getFullYear()}`;

  const [wasCompleted, setWasCompleted] = useState(false);

  // Migration logic: convert old fields to new structure with products array
  const startEditing = (order) => {
    // Backup the job being edited (if it exists in workOrders)
    setBackupJob(order);
    let fields = order.fields;
    // If no fields array, reconstruct a single field from the flat work order record
    if (!fields || !Array.isArray(fields) || fields.length === 0) {
      fields = [{
        id: order.id || `field-${Date.now()}`,
        acres: order.acres || '',
        products: Array.isArray(order.products) ? order.products : (order.chemical ? [order.chemical] : ['']),
        appRate: order.appRate || '',
        kmlData: order.kmlData || null,
        kmlFileName: order.kmlFileName || '',
        coordType: order.coordType || 'Decimal',
        latDec: order.latDec || '',
        lonDec: order.lonDec || '',
        latDecDir: order.latDecDir || 'N',
        lonDecDir: order.lonDecDir || 'W',
        latDMS: order.latDMS || { d: '', m: '', s: '', dir: 'N' },
        lonDMS: order.lonDMS || { d: '', m: '', s: '', dir: 'W' },
        finalLat: order.finalLat || '',
        finalLon: order.finalLon || '',
        estHoursMin: order.estHoursMin || '1.0',
        estHoursMax: order.estHoursMax || '2.0',
      }];
    }
    // Determine order-level fallback product/rate (dispatcher orders store these at the top level)
    const orderProducts = Array.isArray(order.products) && order.products.some(Boolean)
      ? order.products
      : (order.chemical ? [order.chemical] : ['']);
    const orderAppRate = order.appRate || '';

    const migratedFields = fields.map(f => {
      // Field already has a populated products array — leave it alone
      if (Array.isArray(f.products) && f.products.some(Boolean)) return { ...f, appRate: f.appRate || orderAppRate };
      // Field has a per-field chemical string
      if (f.chemical) return { ...f, products: [f.chemical], appRate: f.appRate || orderAppRate };
      // Fall back to order-level product (dispatcher orders have chemical at top level)
      return { ...f, products: orderProducts, appRate: f.appRate || orderAppRate };
    });
    setState({ ...order, fields: migratedFields });
    setWasCompleted(order.status === 'Completed');
    setIsEditing(true);
  };

  const handleSubmit = () => {
    if (!state.title || !state.customer) {
      notify('Title and customer are required.', 'error');
      return;
    }

    // Save one work order record with all fields embedded in a `fields` array
    const id = (state.id && typeof state.id === 'string' && state.id.trim())
      ? state.id
      : `wo-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    const savedFields = (state.fields || []).map((f, i) => ({ ...f, id: f.id || `field-${i + 1}` }));
    // Propagate field[0] coords to top level so all coord checks across the app find them
    const firstField = savedFields[0] || {};
    const topLat = firstField.finalLat || firstField.latDec || state.finalLat || state.latDec || '';
    const topLon = firstField.finalLon || firstField.lonDec || state.finalLon || state.lonDec || '';

    const job = {
      ...state,
      id,
      title: state.title,
      customer: state.customer,
      date: state.date,
      sprayWindowStart: state.sprayWindowStart || '',
      sprayWindowEnd: state.sprayWindowEnd || '',
      selectedAircraft: state.selectedAircraft,
      // Preserve manually-set statuses; only auto-derive Scheduled/Pending Dispatch otherwise.
      status: ['Completed', 'In Progress', 'Paused (Weather Hold)'].includes(state.status)
        ? state.status
        : (state.date ? 'Scheduled' : 'Pending Dispatch'),
      isScheduled: !!state.date,
      fields: savedFields,
      acres: (savedFields.reduce((s, f) => s + (parseFloat(f.acres) || 0), 0) || parseFloat(state.acres) || 0).toFixed(2),
      finalLat: topLat,
      finalLon: topLon,
      latDec: topLat,
      lonDec: topLon,
    };

    if (state.id) {
      setWorkOrders((prev) => {
        const filtered = prev.filter((item) => item && item.id && item.id !== state.id);
        return [job, ...filtered];
      });
    } else {
      setWorkOrders((prev) => [job, ...prev]);
    }

    const isFreshCompletion = state.status === 'Completed' && !wasCompleted;

    setState(defaultWorkOrderState);
    setIsEditing(false);
    setWasCompleted(false);
    setBackupJob(null);
    // Clear draft on successful save
    try { localStorage.removeItem('sprayops-wo-draft'); } catch (_) {}

    notify('Work order saved.', 'success');

    if (isFreshCompletion && onLogMission) {
      onLogMission(job);
    }
  };

  const handleDelete = (id) => {
    if (!window.confirm('Are you sure you want to delete this work order? This cannot be undone.')) return;
    setWorkOrders((prev) => prev.filter((item) => item.id !== id));
    notify('Work order removed.', 'success');
  };

  // Marks a work order complete directly from its card, without opening the full edit form
  const handleCompleteJob = (job) => {
    if (job.status === 'Completed') return;
    const completedJob = { ...job, status: 'Completed' };
    setWorkOrders((prev) => prev.map((item) => (item.id === job.id ? completedJob : item)));
    notify('Work order marked complete.', 'success');
    if (onLogMission) onLogMission(completedJob);
  };

  const handleDrop = (e, date) => {
    const id = e.dataTransfer.getData('text/plain');
    setWorkOrders((prev) => prev.map((job, idx) => {
      if (job.id !== id) {
        // Defensive: if job.id is missing, generate one
        if (!job.id || typeof job.id !== 'string' || job.id.trim() === '') {
          return { ...job, id: `wo-${Date.now()}-${Math.floor(Math.random()*10000)}-d${idx}` };
        }
        return job;
      }
      return {
        ...job,
        date: date.toISOString().slice(0, 10),
        isScheduled: true,
        status: job.status === 'Pending Dispatch' ? 'Scheduled' : job.status,
        id: job.id && typeof job.id === 'string' && job.id.trim() !== '' ? job.id : `wo-${Date.now()}-${Math.floor(Math.random()*10000)}-d${idx}`
      };
    }));
  };

  const handleDropToBacklog = (e) => {
    const id = e.dataTransfer.getData('text/plain');
    setWorkOrders((prev) => prev.map((job, idx) => {
      if (job.id !== id) {
        // Defensive: if job.id is missing, generate one
        if (!job.id || typeof job.id !== 'string' || job.id.trim() === '') {
          return { ...job, id: `wo-${Date.now()}-${Math.floor(Math.random()*10000)}-b${idx}` };
        }
        return job;
      }
      return {
        ...job,
        date: '',
        isScheduled: false,
        status: 'Pending Dispatch',
        id: job.id && typeof job.id === 'string' && job.id.trim() !== '' ? job.id : `wo-${Date.now()}-${Math.floor(Math.random()*10000)}-b${idx}`
      };
    }));
  };

  const dayJobs = (date) => workOrders.filter((w) => w.isScheduled && w.date === date.toISOString().slice(0, 10));

  const [addingAccessPoint, setAddingAccessPoint] = useState(false);
  const [splitFieldsJob, setSplitFieldsJob] = useState(null);
    const [viewMapJob, setViewMapJob] = useState(null);
    const [viewMapFieldIdx, setViewMapFieldIdx] = useState(0);
    const [viewDetailJob, setViewDetailJob] = useState(null);
  const FieldSplitModal = ({ job }) => {
    const modalMapRef = useRef(null);
    const modalMapInstanceRef = useRef(null);
    const fieldLayersRef = useRef([]);
    const groupCounterRef = useRef(0);
    const drawnItemsRef = useRef(null);
    const historyRef = useRef([]);
    const redoStackRef = useRef([]);
    const refreshGroupsRef = useRef(null);
    const dragStateRef = useRef(null);
    const editingSelRef = useRef(null);     // { layer, entry }
    const commitSelEditRef = useRef(null);  // stable ref to commitSelEdit fn
    const [groups, setGroups] = useState([]);
    const [unassignedCount, setUnassignedCount] = useState(0);
    const [canUndo, setCanUndo] = useState(false);
    const [canRedo, setCanRedo] = useState(false);
    const [drawMode, setDrawMode] = useState('rect');
    const [isEditingSel, setIsEditingSel] = useState(false);
    const drawModeRef = useRef('rect');
    const GROUP_COLORS = ['#3b82f6','#f59e0b','#10b981','#a855f7','#ec4899','#06b6d4','#ef4444','#f97316'];

    const pointInPolygon = (point, polygon) => {
      let inside = false;
      const [px, py] = point;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i]; const [xj, yj] = polygon[j];
        if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };

    useEffect(() => {
      if (!modalMapRef.current || !job) return;
      const kmlBlocks = [...(job.kmlData || '').matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
      const polygons = kmlBlocks.map((m) =>
        (m[1] || '').trim().split(/\s+/).map((pair) => {
          const [lonS, latS] = pair.split(',');
          const lat = parseFloat(latS); const lon = parseFloat(lonS);
          return (!isNaN(lat) && !isNaN(lon)) ? [lat, lon] : null;
        }).filter(Boolean)
      ).filter((g) => g.length >= 3);

      const map = L.map(modalMapRef.current, { zoomControl: true, attributionControl: false });
      L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21 }).addTo(map);
      L.tileLayer('https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, pane: 'overlayPane' }).addTo(map);
      modalMapInstanceRef.current = map;

      const allBounds = [];
      const fieldLayers = [];
      polygons.forEach((pts, idx) => {
        const centLat = pts.reduce((s, p) => s + p[0], 0) / pts.length;
        const centLon = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        const layer = L.polygon(pts, { color: '#64748b', weight: 2, fillColor: '#64748b', fillOpacity: 0.4 });
        const acres = (polygonAreaSqM(pts) / 4046.86).toFixed(1);
        layer.bindTooltip(`Polygon ${idx + 1} · ${acres} ac`, { sticky: true });
        layer.addTo(map);
        pts.forEach((p) => allBounds.push(p));
        fieldLayers.push({ layer, pts, centroid: [centLat, centLon], groupIdx: -1, color: '#64748b' });
      });
      fieldLayersRef.current = fieldLayers;
      setUnassignedCount(fieldLayers.length);

      if (allBounds.length > 0) map.fitBounds(allBounds, { padding: [60, 60], maxZoom: 17 });
      else map.setView([39.82, -98.57], 4);

      const drawnItems = new L.FeatureGroup().addTo(map);
      drawnItemsRef.current = drawnItems;

      // Polygon draw tool (secondary mode)
      const drawControl = new L.Control.Draw({
        position: 'topright',
        draw: {
          polygon: { shapeOptions: { color: '#9cd33b', fillColor: '#9cd33b', fillOpacity: 0.15, weight: 2 }, allowIntersection: false },
          rectangle: false, polyline: false, circle: false, circlemarker: false, marker: false,
        },
        edit: { featureGroup: drawnItems, remove: false },
      });
      map.addControl(drawControl);

      const refreshGroups = () => {
        const grouped = {};
        fieldLayersRef.current.forEach((fl) => {
          if (fl.groupIdx === -1) return;
          if (!grouped[fl.groupIdx]) grouped[fl.groupIdx] = { idx: fl.groupIdx, color: fl.color, count: 0, acresSum: 0 };
          grouped[fl.groupIdx].count++;
          grouped[fl.groupIdx].acresSum += polygonAreaSqM(fl.pts) / 4046.86;
        });
        setGroups(Object.values(grouped).map((g) => ({ ...g, acres: g.acresSum.toFixed(1) })));
        setUnassignedCount(fieldLayersRef.current.filter((fl) => fl.groupIdx === -1).length);
      };
      refreshGroupsRef.current = refreshGroups;

      // ── Commit any active selection edit ────────────────────────────────
      const commitSelEdit = () => {
        const editInfo = editingSelRef.current;
        if (!editInfo) return;
        const { layer, entry } = editInfo;
        try { if (layer.editing?.enabled?.()) layer.editing.disable(); } catch (_) {}
        layer.setStyle({ dashArray: '6 3', weight: 2, fillOpacity: 0.12 });
        // Un-assign fields that were in this group
        entry.affectedIdxs.forEach((idx) => {
          const fl = fieldLayersRef.current[idx];
          if (fl && fl.groupIdx === entry.gIdx) {
            fl.groupIdx = -1; fl.color = '#64748b';
            fl.layer.setStyle({ color: '#64748b', fillColor: '#64748b', fillOpacity: 0.4, weight: 2 });
          }
        });
        // Recompute with new shape
        const rawLl = layer.getLatLngs();
        const pts = (Array.isArray(rawLl[0]) ? rawLl[0] : rawLl).map((ll) => [ll.lat, ll.lng]);
        const newAffected = [];
        fieldLayersRef.current.forEach((fl, idx) => {
          if (fl.groupIdx !== -1) return;
          if (pointInPolygon(fl.centroid, pts)) {
            fl.groupIdx = entry.gIdx; fl.color = entry.color;
            fl.layer.setStyle({ color: entry.color, fillColor: entry.color, fillOpacity: 0.55, weight: 3 });
            newAffected.push(idx);
          }
        });
        entry.affectedIdxs.splice(0, entry.affectedIdxs.length, ...newAffected);
        editingSelRef.current = null;
        setIsEditingSel(false);
        refreshGroups();
      };
      commitSelEditRef.current = commitSelEdit;

      // ── Add click-to-edit to a selection layer ───────────────────────────
      const addEditHandling = (selLayer, entry) => {
        try {
          if (!selLayer.editing) selLayer.editing = new L.Edit.Poly(selLayer);
        } catch (_) {}
        selLayer.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          if (editingSelRef.current?.layer === selLayer) {
            commitSelEdit();
          } else {
            if (editingSelRef.current) commitSelEdit();
            try { selLayer.editing.enable(); } catch (_) {}
            selLayer.setStyle({ dashArray: '3 3', weight: 3, fillOpacity: 0.08 });
            editingSelRef.current = { layer: selLayer, entry };
            setIsEditingSel(true);
          }
        });
        selLayer.on('mouseover', () => { if (editingSelRef.current?.layer !== selLayer) selLayer.setStyle({ fillOpacity: 0.22 }); });
        selLayer.on('mouseout', () => { if (editingSelRef.current?.layer !== selLayer) selLayer.setStyle({ fillOpacity: 0.12 }); });
      };

      // ── Apply a rect selection ────────────────────────────────────────────
      const applyRect = (swLat, swLng, neLat, neLng) => {
        const gIdx = groupCounterRef.current++;
        const color = GROUP_COLORS[gIdx % GROUP_COLORS.length];
        const rectPts = [[swLat, swLng],[neLat, swLng],[neLat, neLng],[swLat, neLng]];
        const selLayer = L.rectangle([[swLat, swLng],[neLat, neLng]], { color, fillColor: color, fillOpacity: 0.12, weight: 2, dashArray: '6 3', interactive: true });
        drawnItems.addLayer(selLayer);
        const affectedIdxs = [];
        fieldLayersRef.current.forEach((fl, idx) => {
          if (fl.groupIdx !== -1) return;
          if (pointInPolygon(fl.centroid, rectPts)) {
            fl.groupIdx = gIdx; fl.color = color;
            fl.layer.setStyle({ color, fillColor: color, fillOpacity: 0.55, weight: 3 });
            affectedIdxs.push(idx);
          }
        });
        const entry = { gIdx, color, selLayer, affectedIdxs };
        historyRef.current.push(entry);
        redoStackRef.current = [];
        setCanUndo(true);
        setCanRedo(false);
        refreshGroups();
        addEditHandling(selLayer, entry);
      };

      // Polygon draw handler
      map.on(L.Draw.Event.CREATED, (e) => {
        const gIdx = groupCounterRef.current++;
        const color = GROUP_COLORS[gIdx % GROUP_COLORS.length];
        const selLayer = e.layer;
        selLayer.setStyle({ color, fillColor: color, fillOpacity: 0.12, weight: 2, dashArray: '6 3' });
        drawnItems.addLayer(selLayer);
        const selPts = selLayer.getLatLngs()[0].map((ll) => [ll.lat, ll.lng]);
        const affectedIdxs = [];
        fieldLayersRef.current.forEach((fl, idx) => {
          if (fl.groupIdx !== -1) return;
          if (pointInPolygon(fl.centroid, selPts)) {
            fl.groupIdx = gIdx; fl.color = color;
            fl.layer.setStyle({ color, fillColor: color, fillOpacity: 0.55, weight: 3 });
            affectedIdxs.push(idx);
          }
        });
        const entry = { gIdx, color, selLayer, affectedIdxs };
        historyRef.current.push(entry);
        redoStackRef.current = [];
        setCanUndo(true);
        setCanRedo(false);
        refreshGroups();
        addEditHandling(selLayer, entry);
      });

      // Clicking the map background commits any active selection edit
      map.on('click', () => { if (editingSelRef.current) commitSelEdit(); });

      // ── Custom drag-rectangle handler ───────────────────────────────────
      const container = map.getContainer();

      const onMouseDown = (e) => {
        if (drawModeRef.current !== 'rect') return;
        if (e.button !== 0) return;
        if (editingSelRef.current) return;
        map.dragging.disable();
        const rect = container.getBoundingClientRect();
        const startX = e.clientX - rect.left;
        const startY = e.clientY - rect.top;
        const startLatLng = map.containerPointToLatLng([startX, startY]);
        const overlay = document.createElement('div');
        overlay.style.cssText = `
          position:absolute;pointer-events:none;z-index:10000;
          border:2px solid #9cd33b;background:rgba(156,211,59,0.15);
          box-shadow:0 0 0 1px rgba(0,0,0,0.3);
          left:${startX}px;top:${startY}px;width:0;height:0;
        `;
        container.style.position = 'relative';
        container.appendChild(overlay);
        dragStateRef.current = { startX, startY, startLatLng, overlayEl: overlay, rect };
        e.preventDefault();
      };

      const onMouseMove = (e) => {
        const ds = dragStateRef.current;
        if (!ds) return;
        const x = e.clientX - ds.rect.left;
        const y = e.clientY - ds.rect.top;
        const left = Math.min(x, ds.startX);
        const top = Math.min(y, ds.startY);
        const width = Math.abs(x - ds.startX);
        const height = Math.abs(y - ds.startY);
        ds.overlayEl.style.left = left + 'px';
        ds.overlayEl.style.top = top + 'px';
        ds.overlayEl.style.width = width + 'px';
        ds.overlayEl.style.height = height + 'px';
        e.preventDefault();
      };

      const onMouseUp = (e) => {
        const ds = dragStateRef.current;
        if (!ds) return;
        dragStateRef.current = null;
        container.removeChild(ds.overlayEl);
        map.dragging.enable();
        const rect = ds.rect;
        const endX = e.clientX - rect.left;
        const endY = e.clientY - rect.top;
        if (Math.abs(endX - ds.startX) < 6 && Math.abs(endY - ds.startY) < 6) return;
        const endLatLng = map.containerPointToLatLng([endX, endY]);
        const swLat = Math.min(ds.startLatLng.lat, endLatLng.lat);
        const neLat = Math.max(ds.startLatLng.lat, endLatLng.lat);
        const swLng = Math.min(ds.startLatLng.lng, endLatLng.lng);
        const neLng = Math.max(ds.startLatLng.lng, endLatLng.lng);
        applyRect(swLat, swLng, neLat, neLng);
        e.preventDefault();
      };

      container.addEventListener('mousedown', onMouseDown);
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);

      setTimeout(() => map.invalidateSize(), 100);
      return () => {
        container.removeEventListener('mousedown', onMouseDown);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        map.remove();
        modalMapInstanceRef.current = null;
      };
    }, [job]); // eslint-disable-line react-hooks/exhaustive-deps

    // Keep drawModeRef in sync
    useEffect(() => { drawModeRef.current = drawMode; }, [drawMode]);

    const handleUndo = useCallback(() => {
      commitSelEditRef.current?.();
      if (!historyRef.current.length) return;
      const entry = historyRef.current.pop();
      if (drawnItemsRef.current) drawnItemsRef.current.removeLayer(entry.selLayer);
      entry.affectedIdxs.forEach((idx) => {
        const fl = fieldLayersRef.current[idx];
        if (fl) { fl.groupIdx = -1; fl.color = '#64748b'; fl.layer.setStyle({ color: '#64748b', fillColor: '#64748b', fillOpacity: 0.4, weight: 2 }); }
      });
      redoStackRef.current.push(entry);
      setCanUndo(historyRef.current.length > 0);
      setCanRedo(true);
      refreshGroupsRef.current?.();
    }, []);

    const handleRedo = useCallback(() => {
      commitSelEditRef.current?.();
      if (!redoStackRef.current.length) return;
      const entry = redoStackRef.current.pop();
      if (drawnItemsRef.current) drawnItemsRef.current.addLayer(entry.selLayer);
      entry.affectedIdxs.forEach((idx) => {
        const fl = fieldLayersRef.current[idx];
        if (fl && fl.groupIdx === -1) { fl.groupIdx = entry.gIdx; fl.color = entry.color; fl.layer.setStyle({ color: entry.color, fillColor: entry.color, fillOpacity: 0.55, weight: 3 }); }
      });
      historyRef.current.push(entry);
      setCanUndo(true);
      setCanRedo(redoStackRef.current.length > 0);
      refreshGroupsRef.current?.();
    }, []);

    const handleDeleteGroup = useCallback((gIdxToDelete) => {
      commitSelEditRef.current?.();
      const entryIdx = historyRef.current.findIndex((e) => e.gIdx === gIdxToDelete);
      if (entryIdx === -1) return;
      const [entry] = historyRef.current.splice(entryIdx, 1);
      if (drawnItemsRef.current) drawnItemsRef.current.removeLayer(entry.selLayer);
      entry.affectedIdxs.forEach((idx) => {
        const fl = fieldLayersRef.current[idx];
        if (fl) { fl.groupIdx = -1; fl.color = '#64748b'; fl.layer.setStyle({ color: '#64748b', fillColor: '#64748b', fillOpacity: 0.4, weight: 2 }); }
      });
      redoStackRef.current = [];
      setCanUndo(historyRef.current.length > 0);
      setCanRedo(false);
      refreshGroupsRef.current?.();
    }, []);

    useEffect(() => {
      const onKey = (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); handleUndo(); }
        if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); handleRedo(); }
        if (e.key === 'Escape' && editingSelRef.current) { e.preventDefault(); commitSelEditRef.current?.(); }
      };
      document.addEventListener('keydown', onKey);
      return () => document.removeEventListener('keydown', onKey);
    }, [handleUndo, handleRedo]);

    const handleCreate = () => {
      commitSelEditRef.current?.();
      const fls = fieldLayersRef.current;
      const groupMap = {};
      fls.forEach((fl) => {
        if (fl.groupIdx === -1) return;
        if (!groupMap[fl.groupIdx]) groupMap[fl.groupIdx] = { idx: fl.groupIdx, fields: [] };
        groupMap[fl.groupIdx].fields.push(fl);
      });
      if (Object.keys(groupMap).length === 0) { notify('Draw at least one selection polygon to group fields.', 'error'); return; }

      const newJobs = [];
      Object.values(groupMap).forEach((g, i) => {
        const allPts = g.fields.flatMap((fl) => fl.pts);
        const centLat = allPts.reduce((s, p) => s + p[0], 0) / allPts.length;
        const centLon = allPts.reduce((s, p) => s + p[1], 0) / allPts.length;
        const acres = g.fields.reduce((s, fl) => s + polygonAreaSqM(fl.pts) / 4046.86, 0);
        const placemarks = g.fields.map((fl, fi) => {
          const cs = fl.pts.map(([lat, lon]) => `${lon},${lat},0`).join(' ');
          const closed = `${cs} ${fl.pts[0][1]},${fl.pts[0][0]},0`;
          return `<Placemark><name>Field ${fi + 1}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${closed}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
        }).join('');
        const kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Flight ${i + 1}</name>${placemarks}</Document></kml>`;
        newJobs.push({ ...job, id: `wo-${Date.now()}-grp${g.idx}`, title: `${job.title || job.customer} - Flight ${i + 1}`, kmlData: kml, kmlFileName: `flight-${i + 1}.kml`, finalLat: centLat.toFixed(6), finalLon: centLon.toFixed(6), latDec: centLat.toFixed(6), lonDec: centLon.toFixed(6), acres: Math.round(acres * 10) / 10 });
      });

      const unassigned = fls.filter((fl) => fl.groupIdx === -1);
      if (unassigned.length > 0) {
        const allPts = unassigned.flatMap((fl) => fl.pts);
        const centLat = allPts.reduce((s, p) => s + p[0], 0) / allPts.length;
        const centLon = allPts.reduce((s, p) => s + p[1], 0) / allPts.length;
        const acres = unassigned.reduce((s, fl) => s + polygonAreaSqM(fl.pts) / 4046.86, 0);
        const placemarks = unassigned.map((fl, fi) => { const cs = fl.pts.map(([lat, lon]) => `${lon},${lat},0`).join(' '); const closed = `${cs} ${fl.pts[0][1]},${fl.pts[0][0]},0`; return `<Placemark><name>Field ${fi + 1}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${closed}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`; }).join('');
        const kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Remaining</name>${placemarks}</Document></kml>`;
        newJobs.push({ ...job, id: `wo-${Date.now()}-remaining`, title: `${job.title || job.customer} - Remaining`, kmlData: kml, kmlFileName: 'remaining.kml', finalLat: centLat.toFixed(6), finalLon: centLon.toFixed(6), latDec: centLat.toFixed(6), lonDec: centLon.toFixed(6), acres: Math.round(acres * 10) / 10 });
      }

      setWorkOrders((prev) => [...newJobs, ...prev.filter((w) => w.id !== job.id)]);
      setSelectedMapJob(newJobs[0]);
      setSplitFieldsJob(null);
      notify(`Split into ${newJobs.length} work orders.`, 'success');
    };

    const totalCount = fieldLayersRef.current.length;
    const assignedCount = groups.reduce((s, g) => s + g.count, 0);

    return (
      <div className="fixed inset-0 z-[9999] bg-[#020617] flex flex-col">
        <div className="flex items-center gap-3 px-5 py-3 border-b border-slate-800 bg-slate-900 shrink-0">
          <Layers size={16} className="text-[#9cd33b]" />
          <div className="flex-1 min-w-0">
            <p className="text-[11px] font-black uppercase tracking-widest text-white truncate">Split Fields — {job?.title || job?.customer}</p>
            <p className="text-[9px] font-bold uppercase tracking-widest mt-0.5 transition-colors" style={{ color: isEditingSel ? '#f59e0b' : '#94a3b8' }}>
              {isEditingSel ? 'Drag handles to reshape · Click shape again or Esc to commit' : drawMode === 'rect' ? 'Drag a box over fields to group them · Ctrl+Z undo' : 'Draw a polygon around fields · Ctrl+Z undo'}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button onClick={() => { commitSelEditRef.current?.(); setDrawMode(drawMode === 'rect' ? 'polygon' : 'rect'); }} className={`px-3 py-1.5 rounded-xl text-[9px] font-black uppercase tracking-widest border transition-colors ${drawMode === 'rect' ? 'bg-[#9cd33b]/15 border-[#9cd33b]/40 text-[#9cd33b]' : 'bg-purple-500/15 border-purple-400/40 text-purple-300'}`}>
              {drawMode === 'rect' ? '⬜ Box' : '⬡ Poly'}
            </button>
            <button onClick={handleUndo} disabled={!canUndo} title="Undo (Ctrl+Z)" className="p-2 rounded-xl bg-slate-800 text-slate-400 hover:text-white transition-colors disabled:opacity-30 disabled:cursor-not-allowed"><Undo2 size={14} /></button>
            <button onClick={handleRedo} disabled={!canRedo} title="Redo (Ctrl+Y)" className="p-2 rounded-xl bg-slate-800 text-slate-400 hover:text-white transition-colors disabled:opacity-30 disabled:cursor-not-allowed"><Redo2 size={14} /></button>
            <button onClick={() => setSplitFieldsJob(null)} className="p-2 rounded-xl bg-slate-800 text-slate-400 hover:text-white transition-colors"><X size={14} /></button>
          </div>
        </div>
        <div className="flex flex-1 min-h-0">
          <div ref={modalMapRef} className="flex-1 min-w-0" style={{ cursor: isEditingSel ? 'default' : drawMode === 'rect' ? 'crosshair' : 'default' }} />
          <div className="w-64 bg-slate-900 border-l border-slate-800 flex flex-col shrink-0">
            <div className="p-4 border-b border-slate-800">
              <p className="text-[9px] font-black uppercase tracking-widest text-slate-300">{totalCount} Total Polygons</p>
              <p className="text-[9px] text-slate-500 font-bold mt-1">{assignedCount} grouped · {unassignedCount} unassigned</p>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {groups.length === 0 ? (
                <div className="py-10 px-2 text-center space-y-3">
                  <Layers size={28} className="mx-auto text-slate-700" />
                  <p className="text-[9px] text-slate-500 font-bold uppercase tracking-widest leading-relaxed">{drawMode === 'rect' ? 'Drag a box over fields to group them into one flight' : 'Draw a polygon (top-right toolbar) around fields to group them'}</p>
                </div>
              ) : groups.map((g, i) => (
                <div key={g.idx} className="p-3 rounded-2xl border" style={{ borderColor: g.color + '60', background: g.color + '15' }}>
                  <div className="flex items-center gap-2 mb-1">
                    <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: g.color }} />
                    <p className="text-[10px] font-black uppercase tracking-widest text-white flex-1">Flight {i + 1}</p>
                    <button onClick={() => handleDeleteGroup(g.idx)} className="p-1 rounded-lg text-slate-500 hover:text-red-400 hover:bg-red-400/10 transition-colors" title="Remove this group"><X size={10} /></button>
                  </div>
                  <p className="text-[9px] text-slate-400">{g.count} polygon{g.count !== 1 ? 's' : ''} · {g.acres} ac</p>
                  <p className="text-[8px] text-slate-600 mt-1">Click box on map to edit shape</p>
                </div>
              ))}
              {unassignedCount > 0 && groups.length > 0 && (
                <div className="p-3 rounded-2xl border border-slate-700 bg-slate-800/40">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Remaining</p>
                  <p className="text-[9px] text-slate-500 mt-1">{unassignedCount} polygon{unassignedCount !== 1 ? 's' : ''} → own work order</p>
                </div>
              )}
            </div>
            <div className="p-4 border-t border-slate-800 space-y-2">
              <button onClick={handleCreate} disabled={groups.length === 0} className="w-full py-4 rounded-2xl bg-gradient-to-r from-[#9cd33b] to-[#8ac22a] text-[#020617] font-black uppercase tracking-widest text-[9px] disabled:opacity-30 disabled:cursor-not-allowed transition-all">
                Create {groups.length + (unassignedCount > 0 && groups.length > 0 ? 1 : 0)} Work Orders
              </button>
              <button onClick={() => setSplitFieldsJob(null)} className="w-full py-3 rounded-2xl bg-slate-800 text-slate-400 font-black uppercase tracking-widest text-[9px] hover:bg-slate-700 transition-colors">Cancel</button>
            </div>
          </div>
        </div>
      </div>
    );
  };



    const pointInPolygon = (point, polygon) => {
      let inside = false;
      const [px, py] = point;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [xi, yi] = polygon[i]; const [xj, yj] = polygon[j];
        if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };

  // Helper: extract all viewable fields (with map data) from any work order structure
  const getJobMapFields = (job) => {
    if (!job) return [];
    // Multi-field structure (ScheduleTab / DispatchTab orders)
    if (Array.isArray(job.fields) && job.fields.length > 0) {
      const viewable = job.fields.filter((f) => f.kmlData || (f.latDec && f.lonDec) || (f.finalLat && f.finalLon));
      if (viewable.length > 0) return viewable;
    }
    // Legacy flat structure
    if (job.kmlData || (job.finalLat && job.finalLon) || (job.latDec && job.lonDec)) {
      return [{ _fid: 'legacy', name: job.locationName || job.title || 'Field', kmlData: job.kmlData, kmlFileName: job.kmlFileName, latDec: job.finalLat || job.latDec, lonDec: job.finalLon || job.lonDec }];
    }
    return [];
  };

  const jobHasMapData = (job) =>
    (job.finalLat && job.finalLon) ||
    (job.latDec && job.lonDec) ||
    job.kmlData ||
    (Array.isArray(job.fields) && job.fields.some((f) => f.kmlData || (f.latDec && f.lonDec) || (f.finalLat && f.finalLon)));

    const LeafletJobMap = ({ job, onSetAccessPoint }) => {
    const mapRef = useRef(null);
    const mapInstanceRef = useRef(null);
    const layerGroupRef = useRef(null);

    useEffect(() => {
      if (!mapRef.current) return;

      if (!mapInstanceRef.current) {
        const m = L.map(mapRef.current, { zoomControl: true, attributionControl: false });
        L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21 }).addTo(m);
        L.tileLayer('https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, pane: 'overlayPane' }).addTo(m);
        mapInstanceRef.current = m;
        layerGroupRef.current = L.layerGroup().addTo(m);
      }

      const map = mapInstanceRef.current;
      const layers = layerGroupRef.current;
      layers.clearLayers();

      const lat = parseFloat(job?.finalLat || job?.latDec);
      const lon = parseFloat(job?.finalLon || job?.lonDec);
      const bounds = [];

      if (!isNaN(lat) && !isNaN(lon)) {
        const marker = L.marker([lat, lon]);
        marker.bindPopup(`<div style="font-size:12px;font-weight:800">${job?.title || job?.customer || 'Work Order'}</div><div style="font-size:10px;opacity:0.7">${job?.chemical || ''} · ${getJobAcres(job).toFixed(2)} ac</div>`);
        marker.addTo(layers);
        bounds.push([lat, lon]);
      }

      // Top-level KML
      const kmlGroups = extractKmlLatLngGroups(job?.kmlData);
      kmlGroups.forEach((group) => {
        const polygon = L.polygon(group, { color: '#9cd33b', weight: 3, fillColor: '#9cd33b', fillOpacity: 0.2 });
        polygon.addTo(layers);
        group.forEach((pt) => bounds.push(pt));
      });

      // Fields array (dispatcher / multi-field orders)
      if (Array.isArray(job?.fields)) {
        job.fields.forEach((field, fi) => {
          const fLat = parseFloat(field.finalLat || field.latDec);
          const fLon = parseFloat(field.finalLon || field.lonDec);
          if (!isNaN(fLat) && !isNaN(fLon)) {
            const fMarker = L.marker([fLat, fLon]);
            fMarker.bindPopup(`<div style="font-size:12px;font-weight:800">${field.name || `Field ${fi + 1}`}</div><div style="font-size:10px;opacity:0.7">${Number(field.acres || 0).toFixed(2)} ac</div>`);
            fMarker.addTo(layers);
            bounds.push([fLat, fLon]);
          }
          if (field.kmlData) {
            extractKmlLatLngGroups(field.kmlData).forEach((group) => {
              const polygon = L.polygon(group, { color: '#9cd33b', weight: 3, fillColor: '#9cd33b', fillOpacity: 0.2 });
              polygon.addTo(layers);
              group.forEach((pt) => bounds.push(pt));
            });
          }
        });
      }

      // Access point marker
      const apLat = parseFloat(job?.accessLat);
      const apLon = parseFloat(job?.accessLon);
      if (!isNaN(apLat) && !isNaN(apLon) && apLat !== 0 && apLon !== 0) {
        const apIcon = L.divIcon({
          className: '',
          html: `<div style="background:#f97316;color:#fff;width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:9px;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.5);letter-spacing:0.5px">AP</div>`,
          iconSize: [36, 36],
          iconAnchor: [18, 18],
        });
        L.marker([apLat, apLon], { icon: apIcon })
          .bindPopup(`<b>Access Point</b><br/>${apLat.toFixed(5)}, ${apLon.toFixed(5)}`)
          .addTo(layers);
        bounds.push([apLat, apLon]);
      }

      if (bounds.length > 0) {
        map.fitBounds(bounds, { padding: [24, 24], maxZoom: 17 });
      } else {
        map.setView([39.82, -98.57], 4);
      }

      // Map click handler for access point placement
      map.off('click');
      if (addingAccessPoint && onSetAccessPoint) {
        map.getContainer().style.cursor = 'crosshair';
        map.on('click', (e) => {
          onSetAccessPoint(e.latlng.lat, e.latlng.lng);
          setAddingAccessPoint(false);
          map.getContainer().style.cursor = '';
        });
      } else {
        map.getContainer().style.cursor = '';
      }

      setTimeout(() => map.invalidateSize(), 100);

      return () => {
        if (mapInstanceRef.current) {
          mapInstanceRef.current.remove();
          mapInstanceRef.current = null;
          layerGroupRef.current = null;
        }
      };
    }, [job, addingAccessPoint]);

    return <div ref={mapRef} className="h-full w-full rounded-[2.5rem] overflow-hidden bg-slate-900 border border-slate-800" />;
  };

  const renderCalendar = () => (
    <div className="flex flex-col gap-6 min-w-0 flex-1">
      <div className="flex-1 bg-slate-900 border border-slate-800 rounded-[2.5rem] shadow-xl flex flex-col overflow-hidden min-w-0 min-h-[400px]">
        <div className="p-6 border-b border-slate-800 flex justify-between items-center bg-slate-900/50 min-w-0 gap-4">
          <div className="flex items-center gap-4 lg:gap-6 min-w-0">
            <div className="flex gap-2 shrink-0">
              <button onClick={() => { const d = new Date(calendarBaseDate); d.setDate(d.getDate() - 7); setCalendarBaseDate(d); }} className="p-2 bg-slate-950 rounded-xl hover:bg-slate-800 text-slate-400"><ChevronLeft size={16} /></button>
              <button onClick={() => { const d = new Date(calendarBaseDate); d.setDate(d.getDate() + 7); setCalendarBaseDate(d); }} className="p-2 bg-slate-950 rounded-xl hover:bg-slate-800 text-slate-400"><ChevronRight size={16} /></button>
            </div>
            <span className="text-sm lg:text-lg font-black text-slate-100 uppercase tracking-tight truncate">{calendarDateRange}</span>
          </div>
          <Button variant="secondary" onClick={() => setCalendarBaseDate(new Date())} className="shrink-0 text-[9px] py-2 px-3">Today</Button>
        </div>
        <div className="flex-1 grid grid-cols-7 divide-x divide-slate-800 overflow-x-auto min-w-[600px]">
          {weekDays.map((date, idx) => {
            const isToday = date.toDateString() === new Date().toDateString();
            const jobs = dayJobs(date);
            return (
              <div key={idx} className={`flex flex-col min-w-[85px] ${isToday ? 'bg-[#9cd33b]/5' : ''}`} onDragOver={(e) => e.preventDefault()} onDrop={(e) => handleDrop(e, date)}>
                <div className={`p-2 lg:p-4 text-center border-b border-slate-800 ${isToday ? 'bg-[#9cd33b] text-[#020617]' : 'text-slate-400'}`}>
                  <p className="text-[9px] font-black uppercase tracking-widest mb-1">{date.toLocaleDateString('en-US', { weekday: 'short' })}</p>
                  <p className="text-xl font-black">{date.getDate()}</p>
                </div>
                <div className="flex-1 p-2 space-y-2 overflow-y-auto">
                  {jobs.map((job) => (
                    <div
                      key={job.id}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData('text/plain', job.id)}
                      onClick={() => startEditing(job)}
                      className={`p-2 lg:p-3 rounded-xl text-[9px] lg:text-[10px] shadow-sm border cursor-grab active:cursor-grabbing hover:opacity-80 transition-opacity min-w-0 ${getStatusColor(job.status)}`}
                    >
                      <div className="flex justify-between items-start">
                        <span className="font-black uppercase truncate mb-1 block">{String(job.title || job.customer)}</span>
                        <div className="flex gap-1 shrink-0">
                          <button
                            className="text-slate-400 hover:text-[#9cd33b]"
                            type="button"
                            title="View Details"
                            onClick={(e) => { e.stopPropagation(); setViewDetailJob(job); }}
                          >
                            <Eye size={11} />
                          </button>
                          <button className="text-slate-400 hover:text-white" type="button" title="Edit" onClick={(e) => { e.stopPropagation(); startEditing(job); }}><Pencil size={12} /></button>
                          {job.status !== 'Completed' && (
                            <button
                              className="text-slate-400 hover:text-emerald-400"
                              type="button"
                              title="Complete & Log Work Order"
                              onClick={(e) => { e.stopPropagation(); handleCompleteJob(job); }}
                            >
                              <CheckCircle2 size={12} />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="font-bold opacity-80 font-mono truncate block">{getJobAcres(job).toFixed(2)} AC</div>
                      <NotamCoverageBadge job={job} notams={notams} tzOffset={tzOffset} />
                      <WeatherBadge date={job.date} />
                    </div>
                  ))}
                  <div onClick={() => { setState({ ...defaultWorkOrderState, date: date.toISOString().slice(0, 10), isScheduled: true }); setIsEditing(true); }} className="w-full h-8 lg:h-10 border border-dashed border-slate-700 rounded-xl flex items-center justify-center text-slate-600 hover:border-slate-500 cursor-pointer transition-colors mt-2">
                    <span className="text-[9px] lg:text-[10px] font-black uppercase tracking-widest flex items-center gap-1"><Plus size={10} /> Add</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="w-full bg-slate-900 border border-slate-800 rounded-[2.5rem] flex flex-col shadow-xl overflow-hidden shrink-0 max-h-[400px]" onDragOver={(e) => e.preventDefault()} onDrop={handleDropToBacklog}>
        <div className="p-6 border-b border-slate-800 bg-slate-900/50 flex justify-between items-center min-w-0">
          <span className="text-xs font-black uppercase tracking-widest text-slate-200 flex items-center gap-2 truncate"><Clock size={14} className="text-amber-500 shrink-0" /> Backlog (Unscheduled Orders)</span>
        </div>
        <div className="p-3 border-b border-slate-800 bg-amber-500/5 min-w-0">
          <p className="text-[9px] text-amber-500/80 font-black uppercase tracking-widest text-center truncate">Drag jobs to calendar to schedule</p>
        </div>
        <div className="flex-1 p-4 overflow-y-auto">
          {scheduleStats.unscheduledJobs.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-slate-600 py-8">
              <Clock size={32} className="mb-4 opacity-20" />
              <p className="text-[10px] font-black uppercase tracking-widest text-center px-4">All Caught Up</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {scheduleStats.unscheduledJobs.map((job) => (
                <div
                  key={job.id}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', job.id)}
                  className="bg-slate-950 border border-slate-800 p-4 rounded-2xl cursor-grab hover:border-[#9cd33b]/50 shadow-sm active:cursor-grabbing min-w-0 transition-colors"
                >
                  <div className="flex justify-between items-start mb-2 gap-2 min-w-0">
                    <span className="text-[10px] font-black text-slate-200 uppercase truncate block">{String(job.title || job.customer)}</span>
                    <GripVertical size={14} className="text-slate-600 shrink-0" />
                  </div>
                  <p className="text-xs font-bold text-slate-400 truncate">{String(job.customer)}</p>
                  <p className="text-[9px] text-slate-500 font-mono mt-1 truncate">{getJobAcres(job).toFixed(2)} AC {job.appRate ? `| ${job.appRate} GPA` : ''}</p>
                  <div className="flex justify-end gap-2 mt-2">
                    <button
                      title="View Details"
                      onClick={() => setViewDetailJob(job)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-[#9cd33b] hover:bg-[#9cd33b]/10 transition-colors"
                    >
                      <Eye size={12} />
                    </button>
                    <button title="Edit" onClick={() => startEditing(job)} className={tw.actionBtnEdit}><Pencil size={12} /></button>
                    {job.status !== 'Completed' && (
                      <button
                        title="Complete & Log Work Order"
                        onClick={() => handleCompleteJob(job)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-emerald-500/10 transition-colors"
                      >
                        <CheckCircle2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const renderMapView = () => (
    <div className="flex flex-col lg:flex-row gap-6 h-[calc(100vh-12rem)] min-h-[500px] min-w-0">
      <div className="w-full lg:w-80 bg-slate-900 border border-slate-800 rounded-[3rem] flex flex-col shadow-xl shrink-0 h-full overflow-hidden">
        <div className="p-6 border-b border-slate-800 bg-slate-900/50 min-w-0 shrink-0">
          <h3 className="font-black uppercase tracking-widest text-slate-100 text-xs truncate">Mapped Locations</h3>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0">
          {workOrders.filter((w) => w.status !== 'Completed').map((job) => (
            <div
              key={job.id}
              onClick={() => jobHasMapData(job) ? setSelectedMapJob(job) : setViewDetailJob(job)}
              className={`p-5 rounded-2xl cursor-pointer transition-colors border shadow-sm min-w-0 ${selectedMapJob?.id === job.id ? 'bg-slate-800 border-[#9cd33b]' : 'bg-slate-950 border-slate-800 hover:border-slate-700'}`}
            >
              <div className="flex justify-between items-start mb-2 gap-2 min-w-0">
                <p className="text-[11px] font-black text-slate-200 uppercase truncate block">{String(job.title || job.customer)}</p>
                <div className="flex gap-1 shrink-0">
                  <button
                    onClick={(e) => { e.stopPropagation(); setViewDetailJob(job); }}
                    title="View Details"
                    className="p-1 rounded-lg text-slate-500 hover:text-[#9cd33b] transition-colors"
                  >
                    <Eye size={12} />
                  </button>
                  <button onClick={(e) => { e.stopPropagation(); startEditing(job); }} className={tw.actionBtnEdit}><GripVertical size={14} /></button>
                </div>
              </div>
              <div className="flex items-center gap-2 mt-1">
                {jobHasMapData(job)
                  ? <span className="text-[9px] text-[#9cd33b] font-mono truncate max-w-full">{job.finalLat && job.finalLon ? `${String(job.finalLat)}, ${String(job.finalLon)}` : (job.kmlFileName || 'Drawn Boundary')}</span>
                  : <span className="text-[9px] text-slate-600 font-mono italic">No boundary</span>
                }
              </div>
              <p className="text-[10px] text-slate-400 font-bold uppercase mt-2 tracking-widest truncate">{String(job.date || 'Backlog')} | {getJobAcres(job).toFixed(2)} AC {job.appRate ? `| ${job.appRate} GPA` : ''}</p>
            </div>
          ))}
          {workOrders.filter((w) => w.status !== 'Completed').length === 0 && (
            <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest text-center mt-10">No active work orders</p>
          )}
        </div>
      </div>
      <div className="flex-1 bg-slate-950 border border-slate-800 shadow-xl rounded-[3rem] relative min-w-0 p-2 h-full overflow-hidden z-10 flex flex-col">
        {selectedMapJob ? (
          <>
            <LeafletJobMap
              job={selectedMapJob}
              onSetAccessPoint={(lat, lon) => {
                setWorkOrders((prev) => prev.map((w) =>
                  w.id === selectedMapJob.id ? { ...w, accessLat: lat.toFixed(6), accessLon: lon.toFixed(6) } : w
                ));
                setSelectedMapJob((prev) => prev ? { ...prev, accessLat: lat.toFixed(6), accessLon: lon.toFixed(6) } : prev);
                if (notify) notify(`Access point set: ${lat.toFixed(5)}, ${lon.toFixed(5)}`, 'success');
              }}
            />
            <div className="absolute top-6 right-6 z-[1000] flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setAddingAccessPoint(!addingAccessPoint)}
                className={`px-4 py-3 rounded-2xl text-[9px] font-black uppercase tracking-widest shadow-lg border transition-all flex items-center gap-2 ${
                  addingAccessPoint
                    ? 'bg-orange-500 text-white border-orange-400 shadow-orange-500/30'
                    : 'bg-slate-900/90 text-orange-400 border-orange-500/40 hover:bg-orange-500/20'
                }`}
              >
                <MapPin size={14} />
                {addingAccessPoint ? 'Click Map to Place' : 'Add Access Point'}
              </button>
              {selectedMapJob.accessLat && selectedMapJob.accessLon && (
                <button
                  type="button"
                  onClick={() => {
                    setWorkOrders((prev) => prev.map((w) =>
                      w.id === selectedMapJob.id ? { ...w, accessLat: '', accessLon: '' } : w
                    ));
                    setSelectedMapJob((prev) => prev ? { ...prev, accessLat: '', accessLon: '' } : prev);
                    if (notify) notify('Access point removed', 'info');
                  }}
                  className="px-4 py-2 rounded-2xl bg-slate-900/90 text-red-400 border border-red-500/40 text-[9px] font-black uppercase tracking-widest shadow-lg hover:bg-red-500/20 transition-all"
                >
                  Remove Access Point
                </button>
              )}
              {selectedMapJob.kmlData && (
                <button
                  type="button"
                  onClick={() => setSplitFieldsJob(selectedMapJob)}
                  className="px-4 py-2 rounded-2xl bg-slate-900/90 text-[#9cd33b] border border-[#9cd33b]/40 text-[9px] font-black uppercase tracking-widest shadow-lg hover:bg-[#9cd33b]/20 transition-all flex items-center gap-2"
                >
                  <Layers size={12} /> Split Fields
                </button>
              )}
              {(() => {
                const lat = selectedMapJob.accessLat || selectedMapJob.finalLat || selectedMapJob.latDec
                  || selectedMapJob.fields?.[0]?.finalLat || selectedMapJob.fields?.[0]?.latDec;
                const lon = selectedMapJob.accessLon || selectedMapJob.finalLon || selectedMapJob.lonDec
                  || selectedMapJob.fields?.[0]?.finalLon || selectedMapJob.fields?.[0]?.lonDec;
                return lat && lon ? (
                  <a
                    href={`https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2 rounded-2xl bg-slate-900/90 text-sky-400 border border-sky-500/40 text-[9px] font-black uppercase tracking-widest shadow-lg hover:bg-sky-500/20 transition-all flex items-center gap-2 no-underline"
                  >
                    <MapPin size={12} /> Directions
                  </a>
                ) : null;
              })()}
            </div>
          </>
        ) : (
          <div className="flex h-full items-center justify-center text-slate-600 border border-slate-800/50 rounded-[2.5rem] bg-slate-950/50">
            <div className="text-center px-4">
              <MapPin size={48} className="mx-auto mb-4 opacity-50" />
              <p className="text-[11px] font-black uppercase tracking-widest mt-4">Select a job to view map</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  const handleExportOrdersCsv = () => {
    if (workOrders.length === 0) { notify('No work orders to export.', 'error'); return; }
    const esc = (v) => { const s = String(v ?? ''); return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s; };
    const headers = ['Title','Customer','Date','Status','Acres','Product','Rate (oz/ac)','Aircraft','Location','Latitude','Longitude','Notes'];
    const rows = workOrders.map((w) => [
      w.title, w.customer, w.date, w.status, w.acres, w.product, w.applicationRate,
      (w.selectedAircraft || []).join('; '), w.locationName || '', w.finalLat || '', w.finalLon || '', w.notes || ''
    ].map(esc).join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Work_Orders_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notify('Work orders CSV exported.', 'success');
  };

  return isEditing ? (
    <FormCard
      title={state.id ? 'Edit Work Order' : 'Create Work Order'}
      icon={CalendarDays}
      onSubmit={handleSubmit}
      onCancel={() => {
        // Always safe to cancel — startEditing() never removes the work order from the list.
        // The original data is still in Firestore. Just reset form state.
        setIsEditing(false);
        setState(defaultWorkOrderState);
        setWasCompleted(false);
        setBackupJob(null);
        // Clear any draft saved to localStorage
        try { localStorage.removeItem('sprayops-wo-draft'); } catch (_) {}
      }}
      submitLabel={state.status === 'Completed' && !wasCompleted ? 'Save & Log Mission' : 'Save Schedule'}
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 min-w-0">
        <Input label="Job Title" value={state.title} onChange={(e) => setState({ ...state, title: e.target.value })} required placeholder="e.g. Field 1 Spray" />
        <div className="flex flex-col gap-2 min-w-0">
          <CustomerSelect
            label="Customer"
            value={inlineCustomer ? '' : state.customer}
            customers={customers}
            onAddNew={() => setInlineCustomer(true)}
            onChange={(name) => {
              setInlineCustomer(false);
              setState({ ...state, customer: name });
            }}
            required={!inlineCustomer}
          />
          {inlineCustomer && <InlineCustomerForm data={newCustData} setData={setNewCustData} onClose={() => setInlineCustomer(false)} onSave={() => {
            if (!newCustData.name) { notify('Customer name is required.', 'error'); return; }
            const saved = onAddCustomer(newCustData);
            setState({ ...state, customer: saved.name });
            setNewCustData({ name: '', contactName: '', email: '', phone: '', address: '', city: '', state: '', zip: '' });
            setInlineCustomer(false);
            notify('Customer added.', 'success');
          }} />}
        </div>

        <div className="flex flex-col md:flex-row gap-6 col-span-full">
          {userRole !== 'Dispatcher' && (
            <div className="flex-1">
              <Input
                type="date"
                label="Scheduled Date"
                value={state.date}
                onChange={(e) => {
                  const newDate = e.target.value;
                  let newStatus = state.status;
                  if (newDate && (!newStatus || newStatus === 'Pending Dispatch')) newStatus = 'Scheduled';
                  if (!newDate) newStatus = 'Pending Dispatch';
                  setState({ ...state, date: newDate, status: newStatus, isScheduled: !!newDate });
                }}
              />
            </div>
          )}
          <div className="flex-1">
            <Input
              type="date"
              label="Spray Window Start"
              value={state.sprayWindowStart || ''}
              onChange={(e) => setState({ ...state, sprayWindowStart: e.target.value })}
            />
          </div>
          <div className="flex-1">
            <Input
              type="date"
              label="Spray Window End"
              value={state.sprayWindowEnd || ''}
              onChange={(e) => setState({ ...state, sprayWindowEnd: e.target.value })}
            />
          </div>
          {canAssignAircraft && (
            <div className="flex-1 space-y-2 min-w-0">
              <label className={tw.label}>Assign Aircraft</label>
              <div className="flex flex-wrap gap-2">
                {fleet.map((d) => {
                  const droneId = d.id || 'Unknown';
                  const selected = (state.selectedAircraft || []).includes(droneId);
                  return (
                    <button
                      key={droneId}
                      type="button"
                      onClick={() => {
                        const current = state.selectedAircraft || [];
                        const next = current.includes(droneId) ? current.filter((id) => id !== droneId) : [...current, droneId];
                        const est = calculateEstimate(state.acres, fleet.filter((f) => next.includes(f.id)), state.kmlData, state.appRate);
                        setState({ ...state, selectedAircraft: next, estHoursMin: est.min, estHoursMax: est.max });
                      }}
                      className={`px-4 py-3 rounded-xl border text-[10px] font-black uppercase tracking-widest transition-all truncate max-w-full ${selected ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b] shadow-lg' : 'bg-slate-950 border-slate-800 text-slate-500 hover:border-[#9cd33b]/50'}`}
                    >
                      {droneId}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="col-span-full w-full">
          <label className={tw.label + ' text-lg'}>Fields</label>
          {(state.fields || []).map((field, idx) => (
            <div key={field.id || idx} className="mb-8 border-b border-slate-800 pb-8 w-full">
              <div className="flex items-center gap-2 mb-2">
                <span className="font-black text-xs uppercase tracking-widest text-[#9cd33b]">Field {idx + 1}</span>
                {state.fields.length > 1 && (
                  <button type="button" className="ml-2 px-2 py-1 rounded bg-red-900 text-red-300 text-xs font-bold" onClick={() => setState({ ...state, fields: state.fields.filter((_, i) => i !== idx) })}>Remove Field</button>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 w-full">
                <Input label="Acreage" type="number" value={field.acres} onChange={e => {
                  const value = e.target.value;
                  const est = calculateEstimate(value, fleet.filter((f) => (state.selectedAircraft || []).includes(f.id)), field.kmlData, field.appRate);
                  const newFields = (state.fields || []).map((f, i) => i === idx ? { ...f, acres: value, estHoursMin: est.min, estHoursMax: est.max } : f);
                  setState({ ...state, fields: newFields });
                }} required />
                <div className="flex flex-col gap-2 col-span-1">
                  <label className="text-xs font-bold text-slate-400">Products</label>
                  {(field.products || []).map((productName, pIdx) => (
                    <div key={pIdx} className="flex gap-2 items-center mb-1">
                      <Select
                        label={pIdx === 0 ? undefined : ''}
                        value={productName}
                        onChange={e => {
                          const value = e.target.value;
                          const newFields = (state.fields || []).map((f, i) => {
                            if (i !== idx) return f;
                            const newProducts = [...(f.products || [])];
                            newProducts[pIdx] = value;
                            return { ...f, products: newProducts };
                          });
                          setState({ ...state, fields: newFields });
                        }}
                        required
                      >
                        <option className="bg-slate-900" value="" disabled>
                          Select Product...
                        </option>

                        {products.map((product) => (
                          <option className="bg-slate-900" key={product.id} value={product.name}>
                            {product.name}{product.pesticideType ? ` (${product.pesticideType})` : ''}
                          </option>
                        ))}
                      </Select>
                      {field.products.length > 1 && (
                        <button type="button" className="px-2 py-1 rounded bg-red-900 text-red-300 text-xs font-bold" onClick={() => {
                          const newFields = (state.fields || []).map((f, i) => {
                            if (i !== idx) return f;
                            const newProducts = (f.products || []).filter((_, pi) => pi !== pIdx);
                            return { ...f, products: newProducts };
                          });
                          setState({ ...state, fields: newFields });
                        }}>Remove</button>
                      )}
                    </div>
                  ))}
                  <button type="button" className="mt-1 px-2 py-1 rounded bg-slate-800 text-[#9cd33b] text-xs font-bold" onClick={() => {
                    const newFields = (state.fields || []).map((f, i) => {
                      if (i !== idx) return f;
                      return { ...f, products: [...(f.products || []), ''] };
                    });
                    setState({ ...state, fields: newFields });
                  }}>+ Add Product</button>
                </div>
                <Input label="App Vol. (GPA)" type="number" step="any" value={field.appRate} onChange={e => {
                  const value = e.target.value;
                  const est = calculateEstimate(field.acres, fleet.filter((f) => (state.selectedAircraft || []).includes(f.id)), field.kmlData, value);
                  const newFields = (state.fields || []).map((f, i) => i === idx ? { ...f, appRate: value, estHoursMin: est.min, estHoursMax: est.max } : f);
                  setState({ ...state, fields: newFields });
                }} rightElement={<span className="text-[9px] text-slate-500 font-black">GPA</span>} />
              </div>
              <GeoAndKmlInput
                state={field}
                setState={newFieldOrFn => {
                  const resolved = typeof newFieldOrFn === 'function' ? newFieldOrFn(field) : newFieldOrFn;
                  const newFields = (state.fields || []).map((f, i) => i === idx ? { ...f, ...resolved } : f);
                  setState({ ...state, fields: newFields });
                }}
                notify={notify}
                kmlRef={kmlRef}
                workOrders={workOrders}
                defaultLat={defaultLat}
                defaultLon={defaultLon}
              />
              {(field.estHoursMin || field.estHoursMax) && (
                <div className="mt-3 flex items-center gap-3 px-4 py-3 bg-slate-900/60 border border-[#9cd33b]/30 rounded-xl w-full">
                  <Clock size={16} className="text-[#9cd33b]" />
                  <span className="text-sm font-black uppercase tracking-widest text-slate-200">
                    Est. {field.estHoursMin || '?'} - {field.estHoursMax || '?'} hrs
                  </span>
                  {!state.selectedAircraft?.length && <span className="text-[9px] text-slate-500 font-bold ml-auto">(default 30 ac/hr)</span>}
                </div>
              )}
            </div>
          ))}
          <button type="button" className="mt-2 px-4 py-2 rounded-xl border border-[#9cd33b] text-[#9cd33b] font-black uppercase text-xs tracking-widest bg-slate-900 hover:bg-slate-800 transition w-full" onClick={() => {
            const nextId = `field-${Date.now()}-${Math.floor(Math.random()*1000)}`;
            setState({ ...state, fields: [...state.fields, { ...defaultField, id: nextId }] });
          }}>Add another field</button>
        </div>

        {/* Product and geolocation removed from main form; now only per-field */}

        <Select label="Job Status" value={state.status} onChange={(e) => setState({ ...state, status: e.target.value })}>
          <option className="bg-slate-900" value="Pending Dispatch">Pending Dispatch</option>
          <option className="bg-slate-900" value="Scheduled">Scheduled</option>
          <option className="bg-slate-900" value="In Progress">In Progress</option>
          <option className="bg-slate-900" value="Paused (Weather Hold)">Paused (Weather Hold)</option>
          <option className="bg-slate-900" value="Completed">Completed</option>
          <option className="bg-slate-900" value="Cancelled">Cancelled</option>
        </Select>

        {/* Recurrence removed as requested */}
        {state.recurrence && state.recurrence !== 'none' && (
          <Input type="date" label="Repeat Until" value={state.recurrenceEnd || ''} onChange={(e) => setState({ ...state, recurrenceEnd: e.target.value })} />
        )}
      </div>
    </FormCard>
  ) : (
    <div className="space-y-6 animate-fade-in min-w-0 h-full flex flex-col">
      <Card className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 !p-6 border-[#9cd33b]/20 shrink-0">
        <div className="flex items-center gap-5 min-w-0 flex-1">
          <div className="p-4 bg-gradient-to-br from-[#9cd33b]/20 to-[#9cd33b]/5 border border-[#9cd33b]/30 rounded-[1.5rem] text-[#9cd33b] shrink-0 shadow-[0_0_15px_rgba(156,211,59,0.15)]">
            <CalendarDays size={28} />
          </div>
          <div className="min-w-0">
            <h2 className="text-xl font-black uppercase tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-slate-100 to-slate-400 truncate">Schedule</h2>
            <p className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest mt-1 truncate">Manage Database Records</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-4 shrink-0">
          <div className="flex bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-sm p-1">
            <button onClick={() => setViewMode('calendar')} className={`px-4 py-2 rounded-xl transition-all flex items-center gap-2 text-xs font-black uppercase tracking-widest ${viewMode === 'calendar' ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-500 hover:text-slate-300'}`}><LayoutDashboard size={14} /> Calendar</button>
            <button onClick={() => setViewMode('map')} className={`px-4 py-2 rounded-xl transition-all flex items-center gap-2 text-xs font-black uppercase tracking-widest ${viewMode === 'map' ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-500 hover:text-slate-300'}`}><MapPin size={14} /> Map</button>
          </div>
          <Button variant="secondary" onClick={handleExportOrdersCsv} className="text-[10px]"><Download size={14} /> Export CSV</Button>
          <Button onClick={() => { setState(defaultWorkOrderState); setIsEditing(true); }}><Plus size={16} /> New Order</Button>
        </div>
      </Card>

      <StatsRow stats={scheduleStats} />

      {viewMode === 'calendar' ? renderCalendar() : renderMapView()}
      {splitFieldsJob && <FieldSplitModal job={splitFieldsJob} />}
      {viewDetailJob && (
        <WorkOrderViewModal
          job={viewDetailJob}
          onClose={() => setViewDetailJob(null)}
          onEdit={userRole !== 'Pilot' ? () => { setViewDetailJob(null); startEditing(viewDetailJob); } : undefined}
        />
      )}
      {viewMapJob && (() => {
        const vmFields = getJobMapFields(viewMapJob);
        const safeIdx = Math.min(viewMapFieldIdx, vmFields.length - 1);
        return createPortal(
          <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
            <div className="bg-slate-900 border border-slate-700 rounded-[2.5rem] shadow-2xl w-full max-w-3xl flex flex-col animate-fade-in" style={{ maxHeight: '90vh' }}>
              <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-500/10 rounded-xl text-blue-400"><MapPin size={16} /></div>
                  <div>
                    <h3 className="text-sm font-black uppercase tracking-tight text-slate-100">{viewMapJob.title || viewMapJob.customer}</h3>
                    <p className="text-[9px] text-slate-500 uppercase tracking-widest">{vmFields.length} field{vmFields.length !== 1 ? 's' : ''} with boundaries</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {(() => {
                    const f = vmFields[safeIdx];
                    const lat = viewMapJob.accessLat || f?.finalLat || f?.latDec || viewMapJob.finalLat || viewMapJob.latDec;
                    const lon = viewMapJob.accessLon || f?.finalLon || f?.lonDec || viewMapJob.finalLon || viewMapJob.lonDec;
                    return lat && lon ? (
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-500/10 text-sky-400 border border-sky-500/30 text-[9px] font-black uppercase tracking-widest hover:bg-sky-500/20 transition-colors no-underline"
                      >
                        <MapPin size={11} /> Directions
                      </a>
                    ) : null;
                  })()}
                  <button type="button" onClick={() => setViewMapJob(null)} className="p-2 rounded-xl text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-colors"><X size={16} /></button>
                </div>
              </div>
              {vmFields.length > 1 && (
                <div className="flex gap-2 px-6 pt-4 shrink-0 flex-wrap">
                  {vmFields.map((f, i) => (
                    <button key={f._fid || f.id || i} type="button" onClick={() => setViewMapFieldIdx(i)}
                      className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border transition-all ${
                        safeIdx === i ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]' : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-600'
                      }`}>
                      {f.name || `Field ${i + 1}`}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex-1 overflow-hidden p-4 min-h-[400px]">
                {vmFields.length > 0 ? (
                  <FieldMapper
                    open={true}
                    readOnly={true}
                    initialLat={vmFields[safeIdx]?.latDec || vmFields[safeIdx]?.finalLat}
                    initialLon={vmFields[safeIdx]?.lonDec || vmFields[safeIdx]?.finalLon}
                    initialKml={vmFields[safeIdx]?.kmlData}
                    embedded={true}
                    onClose={() => setViewMapJob(null)}
                  />
                ) : (
                  <div className="flex items-center justify-center h-full text-slate-600 text-[10px] font-black uppercase tracking-widest">No boundary data available</div>
                )}
              </div>
            </div>
          </div>,
          document.body
        );
      })()}
    </div>
  );
}
export default ScheduleTab;
