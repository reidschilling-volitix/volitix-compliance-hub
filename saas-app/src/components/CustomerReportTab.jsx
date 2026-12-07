import { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { FileBarChart, Plus, Trash2, Download, ChevronLeft, ChevronRight, Upload, CloudSun, X, Hand, Ban, Pencil, Sparkles } from 'lucide-react';
import { Button, Card, CustomerSelect, tw } from './ui/components';
import FieldMapper from './FieldMapper';
import ImageEditor from './ImageEditor';
import AiPreview from './AiPreview';
import { aiEditImages } from '../services/aiImageService';
import { parseKmlPolygons, polygonAreaSqM } from '../utils/geometry';
import { THEME_LIST } from '../utils/reportThemes';
import { TitleSlide, FieldSlide, LedgerSlide, SLIDE_W, SLIDE_H, cleanProductName, fmt } from './CustomerReportSlides';
import { renderBoundaryMap, compressImageFile, flightLogPhotoId, composeCollage, PHOTO_KINDS, renderEditedImage, canvasToLimitedJpeg, loadImageElement, renderNodeToCanvas } from '../utils/reportMap';
import { subscribeToCollection, upsertTenantRecord, deleteTenantRecord } from '../services/tenantDataService';
import { db } from '../firebase.js';
import { appId } from '../utils/config';
import { fetchWeatherWindow } from '../utils/weather';

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };

const coordsOf = (o) => {
  const lat = Number.isFinite(parseFloat(o.finalLat)) ? parseFloat(o.finalLat) : num(o.latDec) * (o.latDecDir === 'S' ? -1 : 1);
  const lon = Number.isFinite(parseFloat(o.finalLon)) ? parseFloat(o.finalLon) : num(o.lonDec) * (o.lonDecDir === 'E' ? 1 : -1);
  return lat || lon ? { lat, lon } : null;
};

const minutesBetween = (start, end) => {
  if (!start || !end || !start.includes(':') || !end.includes(':')) return 0;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const d = (eh * 60 + em) - (sh * 60 + sm);
  return d < 0 ? d + 1440 : d;
};

const buildSlides = (logs) => logs.flatMap((log) => {
  const groups = Array.isArray(log.fieldLogGroups) ? log.fieldLogGroups : [];
  if (groups.length) {
    return groups.map((g) => ({
      key: `${log.id}:${g.id}`, logId: log.id, name: g.fieldName || log.locationName || 'Field',
      acres: num(g.acres), kml: g.kmlData, date: g.date || log.date, start: g.startTime || log.startTime, end: g.endTime || log.endTime,
      minutes: minutesBetween(g.startTime || log.startTime, g.endTime || log.endTime),
      wx: { temp: g.temp, humidity: g.humidity, windSpeed: g.windSpeed, windMax: g.windMax, windGust: g.windGust, windGustOnSite: g.windGustOnSite, windDirection: g.windDirection, tempUnit: g.tempUnit, windSpeedText: g.windSpeedText, windDirectionText: g.windDirectionText, tempText: g.tempText, humidityText: g.humidityText, wxSource: g.wxSource, wxKey: g.wxKey },
      coords: coordsOf(g) || coordsOf(log),
      crop: log.whatWasTreated,
      products: log.chemicals?.length ? log.chemicals : String(log.chemical || '').split(',').map((s) => s.trim()).filter(Boolean),
      gpa: log.appRate,
    }));
  }
  return [{
    key: log.id, logId: log.id, name: log.locationName || 'Field',
    acres: num(log.treatedAcreage || log.totalAcreage), kml: log.kmlData, date: log.date, start: log.startTime, end: log.endTime,
    minutes: num(log.flightTimeMinutes) || minutesBetween(log.startTime, log.endTime),
    wx: { temp: log.temp, humidity: log.humidity, windSpeed: log.windSpeed, windMax: log.windMax, windGust: log.windGust, windGustOnSite: log.windGustOnSite, windDirection: log.windDirection, tempUnit: log.tempUnit, windSpeedText: log.windSpeedText, windDirectionText: log.windDirectionText, tempText: log.tempText, humidityText: log.humidityText, wxSource: log.wxSource, wxKey: log.wxKey },
    coords: coordsOf(log),
    crop: log.whatWasTreated,
    products: log.chemicals?.length ? log.chemicals : String(log.chemical || '').split(',').map((s) => s.trim()).filter(Boolean),
    gpa: log.appRate,
  }];
});

const fetchWeatherAt = (coords, date, start, end) => fetchWeatherWindow(coords, date, start || '08:00', end);

const imageId = (reportId, key, kind) => `${reportId}__${key}__${kind}`.replace(/[/\s]/g, '_');
const mapKey = (s, manualKml, excludeKml) => `${s.key}|${s.kml?.length || 0}|${manualKml?.length || 0}|${excludeKml?.length || 0}`;
const TITLE_FALLBACK = '{year} {crop} {type} Application Report';
const SUBTITLE_FALLBACK = 'Field-by-field as-applied flight map verification';
const customerDefaultId = (name) => `rd-${String(name || '').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
const fillTitle = (template, { year, crop, type }) => template
  .replace(/\{year\}/g, year || '').replace(/\{crop\}/g, crop || '').replace(/\{type\}/g, type || '')
  .replace(/\s+/g, ' ').trim();

const newReport = (customer = '') => ({
  id: `rpt-${Date.now()}`, customer, title: '', subtitle: '', titleAuto: true, subtitleAuto: true, theme: 'harvest',
  selectedKeys: [], products: [], slideOpts: {}, includeLedger: true,
});

const ScaledSlide = ({ children }) => {
  const wrapRef = useRef(null);
  const [scale, setScale] = useState(0.6);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const update = () => setScale(Math.min(1, el.clientWidth / SLIDE_W));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={wrapRef} className="w-full">
      <div style={{ width: SLIDE_W * scale, height: SLIDE_H * scale }} className="rounded-xl overflow-hidden border border-slate-700">
        <div style={{ width: SLIDE_W, height: SLIDE_H, transform: `scale(${scale})`, transformOrigin: 'top left' }}>{children}</div>
      </div>
    </div>
  );
};

const CustomerReportTab = ({ company, customers = [], logs = [], products: catalog = [], currentTenantId, notify }) => {
  const [reports, setReports] = useState([]);
  const [draft, setDraft] = useState(null);
  const [images, setImages] = useState({});
  const [maps, setMaps] = useState({});
  const [index, setIndex] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [manualMapKey, setManualMapKey] = useState(null);
  const [excludeMapKey, setExcludeMapKey] = useState(null);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [libraryDrag, setLibraryDrag] = useState(false);
  const [editing, setEditing] = useState(null);
  const [aiTask, setAiTask] = useState(null);
  // Batch-uploaded photos shared by every slide in the report; slides pick from here via slideOpts[key].photoIds.
  const [library, setLibrary] = useState([]);
  const exportRef = useRef(null);
  const companyName = company?.name || 'Volitix Ag, LLC';

  useEffect(() => {
    if (!currentTenantId) return undefined;
    return subscribeToCollection('customer_reports', currentTenantId, setReports);
  }, [currentTenantId]);

  // Saved per-customer title templates plus one shared subtitle (id 'rd-global').
  const [defaults, setDefaults] = useState([]);
  useEffect(() => {
    if (!currentTenantId) return undefined;
    return subscribeToCollection('report_defaults', currentTenantId, setDefaults);
  }, [currentTenantId]);

  const openReport = async (report) => {
    setDraft(report);
    setIndex(0);
    setImages({});
    setLibrary([]);
    try {
      const q = query(collection(db, 'artifacts', appId, 'public', 'data', 'report_images'), where('tenantId', '==', currentTenantId), where('reportId', '==', report.id));
      const snap = await getDocs(q);
      const next = {};
      const lib = [];
      snap.docs.forEach((d) => {
        const v = d.data();
        if (v.slideKey === 'library') lib.push({ id: v.kind, dataUrl: v.dataUrl, enhanced: !!v.enhanced });
        else next[`${v.slideKey}|${v.kind}`] = v.dataUrl;
      });
      setImages(next);
      setLibrary(lib.sort((a, b) => a.id.localeCompare(b.id)));
    } catch (err) {
      console.error(err);
      notify?.('Could not load saved report images.', 'error');
    }
  };

  const availableLogs = useMemo(() => {
    if (!draft?.customer) return [];
    // Mission logs can be saved more than once (duplicate ids or identical re-saved records), so collapse them.
    const unique = new Map();
    const seenIds = new Set();
    logs.filter((l) => l.customer === draft.customer && !seenIds.has(l.id) && seenIds.add(l.id)).forEach((l) => {
      const sig = [l.locationName, l.date, l.startTime, l.endTime, l.treatedAcreage || l.totalAcreage, l.whatWasTreated, l.chemical, (l.chemicals || []).join(',')].join('|');
      const prior = unique.get(sig);
      if (!prior || (!prior.kmlData && l.kmlData)) unique.set(sig, l);
    });
    return [...unique.values()].sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.startTime || '').localeCompare(b.startTime || ''));
  }, [logs, draft?.customer]);

  // Dedupe on what the user sees (field, date, start, acres); duplicates can differ in end time or sit inside sub-log groups.
  const availableSlides = useMemo(() => {
    const unique = new Map();
    buildSlides(availableLogs).forEach((s) => {
      const sig = [s.name, s.date, s.start, s.acres.toFixed(2), s.crop, (s.products || []).join(',')].join('|');
      const prior = unique.get(sig);
      if (!prior || (!prior.kml && s.kml)) unique.set(sig, s);
    });
    return [...unique.values()];
  }, [availableLogs]);
  // Excluded areas come off the work order acres, so every downstream total sees the net figure.
  const excludeSig = JSON.stringify(Object.fromEntries(Object.entries(draft?.slideOpts || {}).map(([k, o]) => [k, `${o.excludeAcres || 0}|${o.acresOverride || ''}`])));
  const slides = useMemo(() => availableSlides.filter((s) => draft?.selectedKeys.includes(s.key)).map((s) => {
    const override = num(draft?.slideOpts[s.key]?.acresOverride);
    if (override > 0) return { ...s, acres: override };
    const excluded = num(draft?.slideOpts[s.key]?.excludeAcres);
    return excluded > 0 ? { ...s, grossAcres: s.acres, acres: Math.max(0, s.acres - excluded) } : s;
  }).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' })
    || (a.date || '').localeCompare(b.date || '') || (a.start || '').localeCompare(b.start || '')), [availableSlides, draft?.selectedKeys, excludeSig]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-populate applicator from mission's assigned PIC when customer selection changes
  useEffect(() => {
    if (!draft) return;
    // Find the first log with an assigned PIC
    const picLog = availableLogs.find((l) => l.picName);
    if (picLog && picLog.picName && (!draft.applicator || draft.applicator === 'Reid Schilling' || draft.applicator === company?.supervisor)) {
      setDraft((d) => ({ ...d, applicator: picLog.picName }));
    }
  }, [availableLogs, draft?.customer]);

  // Seed product rows from the selected logs, pre-filling rates from the product catalog.
  useEffect(() => {
    if (!draft) return;
    const known = new Set(draft.products.map((p) => p.name));
    const missing = [...new Set(slides.flatMap((s) => s.products))].filter((n) => !known.has(n));
    if (!missing.length) return;
    setDraft((d) => ({
      ...d,
      products: [...d.products, ...missing.map((name) => ({ name, rate: String(catalog.find((c) => c.name === name)?.defaultRate || ''), excluded: [] }))],
    }));
  }, [slides]); // eslint-disable-line react-hooks/exhaustive-deps

  // Render boundary maps for slides that have KML.
  // No cancellation flag: a re-run must not strand an in-flight render as a permanent null cache entry.
  useEffect(() => {
    slides.forEach(async (s) => {
      const manualKml = draft?.slideOpts[s.key]?.manualKml || null;
      const excludeKml = draft?.slideOpts[s.key]?.excludeKml || null;
      const cacheKey = mapKey(s, manualKml, excludeKml);
      if ((!s.kml && !manualKml && !excludeKml) || maps[cacheKey] !== undefined) return;
      setMaps((m) => ({ ...m, [cacheKey]: null }));
      const url = await renderBoundaryMap(s.kml, { manualKml, excludeKml });
      setMaps((m) => ({ ...m, [cacheKey]: url }));
    });
  }, [slides, draft?.slideOpts]); // eslint-disable-line react-hooks/exhaustive-deps

  const mapFor = (s) => maps[mapKey(s, draft?.slideOpts[s.key]?.manualKml, draft?.slideOpts[s.key]?.excludeKml)] || null;

  // As-applied photos saved on the flight record; a photo uploaded in the report itself takes priority.
  const [logPhotos, setLogPhotos] = useState({});
  useEffect(() => {
    slides.forEach((s) => {
      if (logPhotos[s.logId] !== undefined) return;
      setLogPhotos((m) => ({ ...m, [s.logId]: {} }));
      PHOTO_KINDS.forEach((kind) => {
        getDoc(doc(db, 'artifacts', appId, 'public', 'data', 'report_images', flightLogPhotoId(s.logId, kind)))
          .then((snap) => { if (snap.exists()) setLogPhotos((m) => ({ ...m, [s.logId]: { ...m[s.logId], [kind]: snap.data().dataUrl } })); })
          .catch(() => {});
      });
    });
  }, [slides]); // eslint-disable-line react-hooks/exhaustive-deps

  const reportPhotoUrls = (s) => PHOTO_KINDS.map((k) => images[`${s.key}|${k}`]).filter(Boolean);
  const ownPhotoUrls = (s) => {
    const picked = (draft?.slideOpts[s.key]?.photoIds || []).map((id) => library.find((l) => l.id === id)?.dataUrl).filter(Boolean);
    return [...reportPhotoUrls(s), ...picked].slice(0, PHOTO_KINDS.length);
  };
  const photoUrlsFor = (s) => {
    const own = ownPhotoUrls(s);
    return own.length ? own : PHOTO_KINDS.map((k) => logPhotos[s.logId]?.[k]).filter(Boolean);
  };
  const photoSig = (urls) => urls.map((u) => `${u.length}:${u.slice(-24)}`).join('|');

  // Several as-applied screenshots for one sub log are merged into a single image.
  const [collages, setCollages] = useState({});
  useEffect(() => {
    slides.forEach((s) => {
      const urls = photoUrlsFor(s);
      const sig = photoSig(urls);
      if (urls.length < 2 || collages[sig] !== undefined) return;
      setCollages((m) => ({ ...m, [sig]: null }));
      composeCollage(urls).then((url) => setCollages((m) => ({ ...m, [sig]: url })));
    });
  }, [slides, images, logPhotos, library, draft?.slideOpts]); // eslint-disable-line react-hooks/exhaustive-deps

  const photoFor = (s) => {
    const urls = photoUrlsFor(s);
    return urls.length < 2 ? (urls[0] || null) : (collages[photoSig(urls)] || null);
  };

  // Auto-fill weather for slides whose log has none recorded; the button below stays as a manual refresh.
  const wxTried = useRef(new Set());
  useEffect(() => {
    if (!draft) return;
    slides.forEach((s) => {
      const has = (v) => v !== undefined && v !== null && v !== '';
      if (wxTried.current.has(s.key) || draft.slideOpts[s.key]?.wx || has(s.wx.windSpeed) || has(s.wx.temp) || !s.coords || !s.date) return;
      wxTried.current.add(s.key);
      fetchWeatherAt(s.coords, s.date, s.start, s.end).then((wx) => patchOpts(s.key, { wx })).catch(() => {});
    });
  }, [slides]); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = useMemo(() => {
    const dates = [...new Set(slides.map((s) => s.date).filter(Boolean))].sort();
    const gpas = [...new Set(slides.map((s) => s.gpa).filter(Boolean))];
    return {
      gpa: gpas.join(' / '),
      acres: slides.reduce((sum, s) => sum + s.acres, 0),
      fields: slides.length,
      dates: dates.length > 1 ? `${dates[0]} \u2013 ${dates[dates.length - 1]}` : dates[0],
    };
  }, [slides]);

  const titleTokens = useMemo(() => {
    const dates = slides.map((s) => s.date).filter(Boolean).sort();
    const crops = [...new Set(slides.map((s) => s.crop).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const crop = crops.join(' & ');
    const selectedProducts = new Set(slides.flatMap((s) => s.products || []));
    const types = [...new Set((draft?.products || [])
      .filter((p) => selectedProducts.has(p.name))
      .map((p) => catalog.find((c) => c.name === p.name)?.pesticideType)
      .filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const type = types.join(' & ');
    return { year: dates[0] ? dates[0].slice(0, 4) : String(new Date().getFullYear()), crop, type };
  }, [slides, draft?.products, catalog]);

  const titleTemplate = defaults.find((d) => d.id === customerDefaultId(draft?.customer))?.title || TITLE_FALLBACK;
  const subtitleDefault = defaults.find((d) => d.id === 'rd-global')?.subtitle ?? SUBTITLE_FALLBACK;

  // Titles stay generated until the user edits them; older blank titles are filled in once.
  useEffect(() => {
    if (!draft) return;
    const p = {};
    const nextTitle = fillTitle(titleTemplate, titleTokens);
    if ((draft.titleAuto === true || (!draft.title && draft.titleAuto === undefined)) && nextTitle !== draft.title) { p.title = nextTitle; p.titleAuto = true; }
    if ((draft.subtitleAuto === true || (!draft.subtitle && draft.subtitleAuto === undefined)) && subtitleDefault !== draft.subtitle) { p.subtitle = subtitleDefault; p.subtitleAuto = true; }
    if (Object.keys(p).length) setDraft((d) => ({ ...d, ...p }));
  }, [draft?.id, draft?.title, draft?.subtitle, draft?.titleAuto, draft?.subtitleAuto, titleTemplate, titleTokens, subtitleDefault]); // eslint-disable-line react-hooks/exhaustive-deps

  // Saving turns the current title back into a template so the year, crop and product type stay dynamic.
  const saveTitleDefault = () => {
    if (!draft.customer || !draft.title) return notify?.('Pick a customer and enter a title first.', 'error');
    let template = draft.title;
    [[titleTokens.year, '{year}'], [titleTokens.crop, '{crop}'], [titleTokens.type, '{type}']].forEach(([value, token]) => { if (value) template = template.split(value).join(token); });
    upsertTenantRecord('report_defaults', { id: customerDefaultId(draft.customer), tenantId: currentTenantId, customer: draft.customer, title: template });
    patch({ titleAuto: true });
    notify?.(`Default title saved for ${draft.customer}.`, 'success');
  };

  const saveSubtitleDefault = () => {
    upsertTenantRecord('report_defaults', { id: 'rd-global', tenantId: currentTenantId, customer: '', subtitle: draft.subtitle || '' });
    patch({ subtitleAuto: true });
    notify?.('Default subtitle saved for all customers.', 'success');
  };

  const deck = useMemo(() => {
    if (!draft) return [];
    return [{ type: 'title' }, ...slides.map((s) => ({ type: 'field', slide: s })), ...(draft.includeLedger && slides.length ? [{ type: 'ledger' }] : [])];
  }, [draft, slides]);
  const safeIndex = Math.min(index, Math.max(0, deck.length - 1));
  const current = deck[safeIndex];

  const patch = (p) => setDraft((d) => ({ ...d, ...p }));
  const patchOpts = (key, p) => setDraft((d) => ({ ...d, slideOpts: { ...d.slideOpts, [key]: { ...(d.slideOpts[key] || {}), ...p } } }));
  const toggleKey = (key) => patch({ selectedKeys: draft.selectedKeys.includes(key) ? draft.selectedKeys.filter((k) => k !== key) : [...draft.selectedKeys, key] });
  const setProduct = (name, p) => patch({ products: draft.products.map((x) => (x.name === name ? { ...x, ...p } : x)) });

  const saveReport = () => {
    if (!draft.customer) return notify?.('Select a customer first.', 'error');
    upsertTenantRecord('customer_reports', { ...draft, tenantId: currentTenantId, updatedAt: new Date().toISOString() });
    notify?.('Report saved.', 'success');
  };

  const deleteReport = async (report) => {
    if (!window.confirm(`Delete report "${report.title || report.customer}"? This cannot be undone.`)) return;
    const q = query(collection(db, 'artifacts', appId, 'public', 'data', 'report_images'), where('tenantId', '==', currentTenantId), where('reportId', '==', report.id));
    const snap = await getDocs(q).catch(() => null);
    snap?.docs.forEach((d) => deleteTenantRecord('report_images', d.id));
    deleteTenantRecord('customer_reports', report.id);
    if (draft?.id === report.id) setDraft(null);
  };

  const uploadImage = async (slideKey, kind, file) => {
    if (!file) return;
    try {
      const dataUrl = await compressImageFile(file);
      if (dataUrl.length > 900000) return notify?.('Image is too large even after compression. Try a smaller photo.', 'error');
      setImages((m) => ({ ...m, [`${slideKey}|${kind}`]: dataUrl }));
      upsertTenantRecord('report_images', { id: imageId(draft.id, slideKey, kind), tenantId: currentTenantId, reportId: draft.id, slideKey, kind, dataUrl });
      // Persist the report so the image is never orphaned from its parent.
      upsertTenantRecord('customer_reports', { ...draft, tenantId: currentTenantId, updatedAt: new Date().toISOString() });
    } catch (err) {
      notify?.(err.message, 'error');
    }
  };

  // Zips are unpacked in the browser so a whole folder of screenshots can be dropped at once.
  const expandFiles = async (files) => {
    const out = [];
    for (const file of files) {
      if (/\.zip$/i.test(file.name) || /zip/.test(file.type)) {
        try {
          const { default: JSZip } = await import('jszip');
          const zip = await JSZip.loadAsync(file);
          const entries = Object.values(zip.files)
            .filter((e) => !e.dir && !e.name.startsWith('__MACOSX') && !/(^|\/)\./.test(e.name) && /\.(jpe?g|png|webp)$/i.test(e.name))
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
          for (const e of entries) {
            const ext = e.name.split('.').pop().toLowerCase();
            out.push(new File([await e.async('blob')], e.name.split('/').pop(), { type: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg' }));
          }
          if (!entries.length) notify?.(`${file.name} has no JPG, PNG or WebP images.`, 'error');
        } catch (_) {
          notify?.(`Could not read ${file.name}.`, 'error');
        }
      } else if (file.type.startsWith('image/')) {
        out.push(file);
      }
    }
    return out;
  };

  const addToLibrary = async (files) => {
    setLibraryBusy(true);
    const images = await expandFiles(files);
    if (!images.length) { setLibraryBusy(false); return; }
    await uploadLibrary(images);
  };

  const uploadLibrary = async (files) => {
    setLibraryBusy(true);
    const added = [];
    const stamp = Date.now();
    try {
      for (const [i, file] of files.entries()) {
        const dataUrl = await compressImageFile(file);
        if (dataUrl.length > 900000) { notify?.(`${file.name} was too large and was skipped.`, 'error'); continue; }
        const id = `lib-${stamp}-${String(i).padStart(3, '0')}`;
        upsertTenantRecord('report_images', { id: imageId(draft.id, 'library', id), tenantId: currentTenantId, reportId: draft.id, slideKey: 'library', kind: id, dataUrl });
        added.push({ id, dataUrl });
      }
      setLibrary((l) => [...l, ...added]);
      upsertTenantRecord('customer_reports', { ...draft, tenantId: currentTenantId, updatedAt: new Date().toISOString() });
      if (added.length) notify?.(`${added.length} photo${added.length === 1 ? '' : 's'} added to the library.`, 'success');
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setLibraryBusy(false);
    }
  };

  const saveLibraryImage = (id, dataUrl, enhanced) => upsertTenantRecord('report_images', { id: imageId(draft.id, 'library', id), tenantId: currentTenantId, reportId: draft.id, slideKey: 'library', kind: id, dataUrl, enhanced });

  // Upscale and sharpen every library photo once; the flag stops repeat runs from over-sharpening.
  const enhanceAll = async () => {
    setLibraryBusy(true);
    try {
      for (const item of library.filter((l) => !l.enhanced)) {
        const img = await loadImageElement(item.dataUrl);
        const dataUrl = canvasToLimitedJpeg(renderEditedImage(img, { contrast: 10, saturation: 5, sharpen: 0.6, upscale: 1.5, maxWidth: 2000 }));
        saveLibraryImage(item.id, dataUrl, true);
        setLibrary((l) => l.map((x) => (x.id === item.id ? { ...x, dataUrl, enhanced: true } : x)));
      }
      notify?.('Library photos enhanced.', 'success');
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setLibraryBusy(false);
    }
  };

  const saveEditedImage = (dataUrl) => {
    if (editing.type === 'lib') {
      const prior = library.find((l) => l.id === editing.id);
      saveLibraryImage(editing.id, dataUrl, !!prior?.enhanced);
      setLibrary((l) => l.map((x) => (x.id === editing.id ? { ...x, dataUrl } : x)));
    } else {
      setImages((m) => ({ ...m, [`${editing.slideKey}|${editing.kind}`]: dataUrl }));
      upsertTenantRecord('report_images', { id: imageId(draft.id, editing.slideKey, editing.kind), tenantId: currentTenantId, reportId: draft.id, slideKey: editing.slideKey, kind: editing.kind, dataUrl });
    }
    setEditing(null);
  };

  const removeLibraryImage = (id) => {
    deleteTenantRecord('report_images', imageId(draft.id, 'library', id));
    setLibrary((l) => l.filter((x) => x.id !== id));
    setDraft((d) => ({
      ...d,
      slideOpts: Object.fromEntries(Object.entries(d.slideOpts).map(([k, o]) => [k, o.photoIds ? { ...o, photoIds: o.photoIds.filter((p) => p !== id) } : o])),
    }));
  };

  const togglePick = (slideKey, id) => {
    const ids = draft.slideOpts[slideKey]?.photoIds || [];
    if (!ids.includes(id) && ids.length + reportPhotoUrls({ key: slideKey }).length >= PHOTO_KINDS.length) return notify?.(`A slide can show up to ${PHOTO_KINDS.length} photos.`, 'info');
    patchOpts(slideKey, { photoIds: ids.includes(id) ? ids.filter((p) => p !== id) : [...ids, id] });
  };

  const uploadPhotos = async (slideKey, files) => {
    const free = PHOTO_KINDS.filter((k) => !images[`${slideKey}|${k}`]);
    if (files.length > free.length) notify?.(`Only ${PHOTO_KINDS.length} photos fit per slide; extra files were skipped.`, 'info');
    for (const [i, file] of files.slice(0, free.length).entries()) await uploadImage(slideKey, free[i], file);
  };

  const removeImage = (slideKey, kind) => {
    setImages((m) => { const n = { ...m }; delete n[`${slideKey}|${kind}`]; return n; });
    deleteTenantRecord('report_images', imageId(draft.id, slideKey, kind));
  };

  const applyManualAreas = (slideKey, { kmlData }) => {
    const acres = parseKmlPolygons(kmlData).reduce((sum, ring) => sum + polygonAreaSqM(ring) / 4046.86, 0);
    patchOpts(slideKey, { manualKml: kmlData, manualAcres: Math.round(acres * 100) / 100 });
  };
  const clearManualAreas = (slideKey) => setDraft((d) => {
    const { manualKml, manualAcres, ...rest } = d.slideOpts[slideKey] || {};
    return { ...d, slideOpts: { ...d.slideOpts, [slideKey]: rest } };
  });
  const applyExcludedAreas = (slideKey, { kmlData }) => {
    const acres = parseKmlPolygons(kmlData).reduce((sum, ring) => sum + polygonAreaSqM(ring) / 4046.86, 0);
    patchOpts(slideKey, { excludeKml: kmlData, excludeAcres: Math.round(acres * 100) / 100 });
  };
  const clearExcludedAreas = (slideKey) => setDraft((d) => {
    const { excludeKml, excludeAcres, excludeReason, ...rest } = d.slideOpts[slideKey] || {};
    return { ...d, slideOpts: { ...d.slideOpts, [slideKey]: rest } };
  });

  // AI results are previewed first; accepting makes them this slide's own photos in place of any picks or earlier uploads.
  const runAi = async (mode, slide = current?.slide) => {
    const before = photoUrlsFor(slide);
    if (!before.length) return notify?.('Add or pick photos for this slide first.', 'error');
    setAiTask({ mode, slideKey: slide.key, status: 'running', before, after: [], approximate: false });
    try {
      const after = await before.reduce(async (acc, url) => [...(await acc), await aiEditImages({ mode, images: [url] })], Promise.resolve([]));
      setAiTask((t) => (t ? { ...t, status: 'done', after } : t));
    } catch (err) {
      setAiTask((t) => (t ? { ...t, status: 'error', error: err.message } : t));
    }
  };


  const acceptAi = () => {
    const { slideKey, after } = aiTask;
    PHOTO_KINDS.forEach((kind, i) => {
      if (after[i]) {
        setImages((m) => ({ ...m, [`${slideKey}|${kind}`]: after[i] }));
        upsertTenantRecord('report_images', { id: imageId(draft.id, slideKey, kind), tenantId: currentTenantId, reportId: draft.id, slideKey, kind, dataUrl: after[i] });
      } else if (images[`${slideKey}|${kind}`]) {
        removeImage(slideKey, kind);
      }
    });
    patchOpts(slideKey, { photoIds: [], approximateMap: !!aiTask.approximate });
    setAiTask(null);
    notify?.('AI result applied to this slide.', 'success');
  };

  const hasLogWeather = (s) => [s.wx.windSpeed, s.wx.temp, s.wx.humidity].some((v) => v !== undefined && v !== null && v !== '');
  const revertWeather = (slideKey) => setDraft((d) => {
    const { wx, ...rest } = d.slideOpts[slideKey] || {};
    return { ...d, slideOpts: { ...d.slideOpts, [slideKey]: rest } };
  });

  const fillWeather = async (slide) => {
    if (!slide.coords || !slide.date) return notify?.('This log needs a date and coordinates to look up weather.', 'error');
    try {
      patchOpts(slide.key, { wx: await fetchWeatherAt(slide.coords, slide.date, slide.start, slide.end) });
      notify?.('Weather filled.', 'success');
    } catch (_) {
      notify?.('Weather unavailable for that date and location.', 'error');
    }
  };

  const slideProps = (s) => ({
    slide: s, opts: draft.slideOpts[s.key], products: draft.products, report: draft, company: companyName,
    mapUrl: mapFor(s), fsaUrl: images[`${s.key}|fsa`], photoUrl: photoFor(s),
  });
  const renderSlide = (item, forExport = false) => {
    if (item.type === 'title') return <TitleSlide report={draft} company={companyName} totals={totals} />;
    if (item.type === 'ledger') return <LedgerSlide slides={slides} optsByKey={draft.slideOpts} products={draft.products} report={draft} company={companyName} totals={totals} />;
    return <FieldSlide {...slideProps(item.slide)} editorPlaceholders={!forExport} />;
  };

  useEffect(() => {
    if (!exporting) return;
    (async () => {
      try {
        const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')]);
        const pdf = new jsPDF({ orientation: 'landscape', unit: 'px', format: [SLIDE_W, SLIDE_H], hotfixes: ['px_scaling'] });
        const nodes = [...exportRef.current.children];
        await Promise.all(nodes.flatMap((n) => [...n.querySelectorAll('img')]).map((img) => img.decode?.().catch(() => null)));
        for (let i = 0; i < nodes.length; i += 1) {
          // Native browser text rendering first; html2canvas mis-spaces words, so it is only the fallback.
          const canvas = await renderNodeToCanvas(nodes[i], SLIDE_W, SLIDE_H, 2)
            .catch(() => html2canvas(nodes[i], { scale: 1.5, useCORS: true, backgroundColor: '#ffffff' }));
          if (i > 0) pdf.addPage([SLIDE_W, SLIDE_H], 'landscape');
          pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, SLIDE_W, SLIDE_H);
        }
        pdf.save(`${String(draft.title || draft.customer || 'Application_Report').replace(/[^a-z0-9]+/gi, '_')}.pdf`);
        notify?.('Presentation PDF downloaded.', 'success');
      } catch (err) {
        console.error(err);
        notify?.('Unable to generate the PDF.', 'error');
      } finally {
        setExporting(false);
      }
    })();
  }, [exporting]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!draft) {
    return (
      <div className="space-y-8 animate-fade-in min-w-0">
        <Card className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 !p-6 border-[#9cd33b]/20">
          <div className="flex items-center gap-5">
            <div className="p-4 bg-[#9cd33b]/10 border border-[#9cd33b]/30 rounded-[1.5rem] text-[#9cd33b]"><FileBarChart size={28} /></div>
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight text-slate-100">Customer Reports</h2>
              <p className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest mt-1">Build a presentation from your flight logs</p>
            </div>
          </div>
          <Button onClick={() => { setDraft({ ...newReport(), applicator: company?.supervisor || 'Reid Schilling' }); setImages({}); setIndex(0); }}><Plus size={16} /> New Report</Button>
        </Card>
        <Card>
          {reports.length === 0 && <p className="text-center text-slate-500 font-bold uppercase tracking-widest text-[10px] py-8">No reports yet.</p>}
          <div className="divide-y divide-slate-800/60">
            {[...reports].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0">
                  <p className="font-black text-slate-100 truncate">{r.title || 'Untitled report'}</p>
                  <p className="text-[10px] text-slate-500 uppercase tracking-widest">{r.customer} {'\u00b7'} {(r.selectedKeys || []).length} fields</p>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <button onClick={() => openReport(r)} className="text-blue-500 hover:text-blue-400 font-black uppercase tracking-widest text-[10px]">Open</button>
                  <button onClick={() => deleteReport(r)} className="text-red-500 hover:text-red-400"><Trash2 size={16} /></button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  }

  const slideKey = current?.type === 'field' ? current.slide.key : null;
  const FileBtn = ({ kind, label }) => (
    <div className="space-y-1">
      <label className={`${tw.btnBase} ${tw.btnSecondary} cursor-pointer !py-2.5 !text-[10px]`}>
        <Upload size={13} /> {images[`${slideKey}|${kind}`] ? `Replace ${label}` : `Upload ${label}`}
        <input type="file" accept="image/*" className="hidden" onChange={(e) => { uploadImage(slideKey, kind, e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {images[`${slideKey}|${kind}`] && <button onClick={() => removeImage(slideKey, kind)} className="text-[9px] text-red-400 font-black uppercase tracking-widest flex items-center gap-1"><X size={10} /> Remove {label}</button>}
    </div>
  );

  return (
    <div className="space-y-6 animate-fade-in min-w-0">
      <Card className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 !p-5">
        <button onClick={() => setDraft(null)} className="text-[10px] text-slate-400 hover:text-slate-200 font-black uppercase tracking-widest">{'\u2190'} All Reports</button>
        <div className="flex gap-3 w-full md:w-auto">
          <Button variant="secondary" onClick={saveReport}>Save</Button>
          <Button onClick={() => setExporting(true)} disabled={exporting || slides.length === 0}><Download size={16} /> {exporting ? 'Building PDF\u2026' : 'Download PDF'}</Button>
        </div>
      </Card>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="space-y-6 min-w-0">
          <Card className="space-y-4 !p-6">
            <h3 className="text-[10px] uppercase tracking-widest text-[#9cd33b] font-black">Report Setup</h3>
            <CustomerSelect label="Customer" value={draft.customer} customers={customers} onChange={(name) => patch({ customer: name, selectedKeys: [], products: [] })} />
            <div className="space-y-1"><label className={tw.label}>Title</label><input className={tw.input} value={draft.title} onChange={(e) => patch({ title: e.target.value, titleAuto: false })} placeholder="2026 Corn Fungicide Application Report" />
              <div className="flex flex-wrap gap-3 pl-1">
                <button type="button" onClick={saveTitleDefault} className="text-[9px] font-black uppercase tracking-widest text-[#9cd33b] hover:underline">Save as default for this customer</button>
                {!draft.titleAuto && <button type="button" onClick={() => patch({ titleAuto: true })} className="text-[9px] font-black uppercase tracking-widest text-slate-400 hover:underline">Use default</button>}
              </div>
            </div>
            <div className="space-y-1.5">
              <label className={tw.label}>Slide Style</label>
              <div className="grid grid-cols-2 gap-2">
                {THEME_LIST.map((t) => (
                  <button key={t.id} type="button" onClick={() => patch({ theme: t.id })} className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-[10px] font-black uppercase tracking-widest ${(draft.theme || 'harvest') === t.id ? 'border-[#9cd33b] bg-[#9cd33b]/10 text-[#9cd33b]' : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'}`}>
                    <span className="flex shrink-0 overflow-hidden rounded-md border border-slate-600">{t.swatch.map((c) => <span key={c} style={{ background: c, width: 14, height: 22, display: 'block' }} />)}</span>
                    <span className="break-words">{t.label}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1"><label className={tw.label}>Applicator (shown on title slide)</label><input className={tw.input} value={draft.applicator || ''} onChange={(e) => patch({ applicator: e.target.value })} placeholder="Reid Schilling" /></div>
            <div className="space-y-1"><label className={tw.label}>Subtitle</label><input className={tw.input} value={draft.subtitle} onChange={(e) => patch({ subtitle: e.target.value, subtitleAuto: false })} placeholder="As-applied flight map verification" />
              <div className="flex flex-wrap gap-3 pl-1">
                <button type="button" onClick={saveSubtitleDefault} className="text-[9px] font-black uppercase tracking-widest text-[#9cd33b] hover:underline">Save as default subtitle</button>
                {!draft.subtitleAuto && <button type="button" onClick={() => patch({ subtitleAuto: true })} className="text-[9px] font-black uppercase tracking-widest text-slate-400 hover:underline">Use default</button>}
              </div>
            </div>
            <label className="flex items-center gap-2 text-[11px] text-slate-300 font-bold"><input type="checkbox" checked={draft.includeLedger} onChange={(e) => patch({ includeLedger: e.target.checked })} /> Include master ledger slide</label>
          </Card>

          <Card className="space-y-3 !p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] uppercase tracking-widest text-[#9cd33b] font-black">Fields ({draft.selectedKeys.length}/{availableSlides.length})</h3>
              <button className="text-[10px] text-slate-400 font-black uppercase tracking-widest" onClick={() => patch({ selectedKeys: draft.selectedKeys.length === availableSlides.length ? [] : availableSlides.map((s) => s.key) })}>Toggle all</button>
            </div>
            {!draft.customer && <p className="text-[10px] text-slate-500 uppercase tracking-widest">Select a customer to see their flight logs.</p>}
            {draft.customer && availableSlides.length === 0 && <p className="text-[10px] text-slate-500 uppercase tracking-widest">No flight logs match.</p>}
            <div className="max-h-72 overflow-y-auto space-y-1.5">
              {availableSlides.map((s) => (
                <label key={s.key} className="flex items-center gap-3 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 cursor-pointer">
                  <input type="checkbox" checked={draft.selectedKeys.includes(s.key)} onChange={() => toggleKey(s.key)} />
                  <span className="font-bold truncate flex-1">{s.name}</span>
                  <span className="text-slate-500 font-mono text-[10px] shrink-0">{s.date}{s.start ? ` ${s.start}` : ''} {'\u2013'} {s.acres.toFixed(1)} ac</span>
                </label>
              ))}
            </div>
          </Card>

          <Card
            className={`space-y-3 !p-6 transition-colors ${libraryDrag ? 'ring-2 ring-[#9cd33b]' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setLibraryDrag(true); }}
            onDragLeave={() => setLibraryDrag(false)}
            onDrop={(e) => { e.preventDefault(); setLibraryDrag(false); if (!libraryBusy) addToLibrary([...e.dataTransfer.files]); }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] uppercase tracking-widest text-[#9cd33b] font-black">Photo Library ({library.length})</h3>
              <div className="flex items-center gap-2">
                {library.some((l) => !l.enhanced) && (
                  <Button variant="secondary" className="!py-2 !px-3 !text-[10px]" onClick={enhanceAll} disabled={libraryBusy}><Sparkles size={12} /> Enhance all</Button>
                )}
                <label className={`${tw.btnBase} ${tw.btnSecondary} cursor-pointer !py-2 !px-3 !text-[10px]`}>
                  <Upload size={12} /> {libraryBusy ? 'Working\u2026' : 'Batch Upload'}
                  <input type="file" accept="image/*,.zip,application/zip" multiple className="hidden" disabled={libraryBusy} onChange={(e) => { addToLibrary([...e.target.files]); e.target.value = ''; }} />
                </label>
              </div>
            </div>
            {library.length === 0
              ? <p className="text-[10px] text-slate-500 uppercase tracking-widest">Drag and drop a .zip or images here, then pick which ones go on each slide.</p>
              : (
                <div className="grid grid-cols-3 gap-3 max-h-64 overflow-y-auto">
                  {library.map((img) => (
                    <div key={img.id} className="space-y-1">
                      <div className="relative">
                        <img src={img.dataUrl} alt="" className="h-20 w-full object-cover rounded-lg border border-slate-700" />
                        <button type="button" onClick={() => removeLibraryImage(img.id)} className="absolute -top-1.5 -right-1.5 bg-slate-950 border border-slate-700 rounded-full p-0.5 text-red-400"><X size={10} /></button>
                      </div>
                      <button type="button" onClick={() => setEditing({ type: 'lib', id: img.id, src: img.dataUrl })} className="w-full flex items-center justify-center gap-1 py-1 rounded-md bg-slate-800 border border-slate-700 text-[9px] font-black uppercase tracking-widest text-[#9cd33b] hover:bg-slate-700"><Pencil size={10} /> Crop / Flip / Edit</button>
                    </div>
                  ))}
                </div>
              )}
          </Card>

          {draft.products.length > 0 && (
            <Card className="space-y-3 !p-6">
              <h3 className="text-[10px] uppercase tracking-widest text-[#9cd33b] font-black">Products & Rates (fl oz/ac)</h3>
              {draft.products.map((p) => (
                <div key={p.name} className="flex items-center gap-3">
                  <span className="text-xs text-slate-200 font-bold flex-1 truncate">{cleanProductName(p.name)}</span>
                  <input type="number" step="0.1" className={`${tw.input} !w-24 !p-2.5`} value={p.rate} onChange={(e) => setProduct(p.name, { rate: e.target.value })} />
                </div>
              ))}
            </Card>
          )}
        </div>

        <div className="xl:col-span-2 space-y-4 min-w-0">
          {current ? <ScaledSlide>{renderSlide(current)}</ScaledSlide> : null}
          <div className="flex items-center justify-between">
            <Button variant="secondary" onClick={() => setIndex(Math.max(0, safeIndex - 1))} disabled={safeIndex === 0}><ChevronLeft size={16} /></Button>
            <span className="text-[10px] text-slate-400 font-black uppercase tracking-widest">Slide {safeIndex + 1} of {deck.length}</span>
            <Button variant="secondary" onClick={() => setIndex(Math.min(deck.length - 1, safeIndex + 1))} disabled={safeIndex >= deck.length - 1}><ChevronRight size={16} /></Button>
          </div>

          {current?.type === 'field' && (
            <Card className="space-y-4 !p-6">
              <h3 className="text-[10px] uppercase tracking-widest text-[#9cd33b] font-black">Slide: {current.slide.name}</h3>
              <div className="flex flex-wrap gap-4 items-start">
                <FileBtn kind="fsa" label="FSA Map" />
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {PHOTO_KINDS.filter((k) => images[`${slideKey}|${k}`]).map((k) => (
                      <div key={k} className="relative">
                        <img src={images[`${slideKey}|${k}`]} alt="" className="h-12 w-12 object-cover rounded-lg border border-slate-700" />
                        <button type="button" onClick={() => removeImage(slideKey, k)} className="absolute -top-1.5 -right-1.5 bg-slate-950 border border-slate-700 rounded-full p-0.5 text-red-400"><X size={10} /></button>
                        <button type="button" onClick={() => setEditing({ type: 'slide', slideKey, kind: k, src: images[`${slideKey}|${k}`] })} className="absolute bottom-0.5 left-0.5 bg-slate-950/80 rounded p-0.5 text-[#9cd33b]"><Pencil size={10} /></button>
                      </div>
                    ))}
                    {PHOTO_KINDS.some((k) => !images[`${slideKey}|${k}`]) && (
                      <label className={`${tw.btnBase} ${tw.btnSecondary} cursor-pointer !py-2.5 !text-[10px]`}>
                        <Upload size={13} /> {reportPhotoUrls(current.slide).length ? 'Add Another Photo' : 'Upload Controller Photos'}
                        <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { uploadPhotos(slideKey, [...e.target.files]); e.target.value = ''; }} />
                      </label>
                    )}
                  </div>
                </div>
                <Button variant="secondary" className="!py-2.5 !text-[10px]" onClick={() => setManualMapKey(slideKey)}><Hand size={13} /> {draft.slideOpts[slideKey]?.manualKml ? 'Edit manual flight areas' : 'Mark manual flight areas'}</Button>
                {draft.slideOpts[slideKey]?.manualKml && (
                  <Button variant="secondary" className="!py-2.5 !text-[10px]" onClick={() => clearManualAreas(slideKey)}>Clear manual areas</Button>
                )}
                <Button variant="secondary" className="!py-2.5 !text-[10px]" onClick={() => setExcludeMapKey(slideKey)}><Ban size={13} /> {draft.slideOpts[slideKey]?.excludeKml ? 'Edit excluded areas' : 'Exclude areas'}</Button>
                {draft.slideOpts[slideKey]?.excludeKml && (
                  <Button variant="secondary" className="!py-2.5 !text-[10px]" onClick={() => clearExcludedAreas(slideKey)}>Clear excluded areas</Button>
                )}
                <Button variant="secondary" className="!py-2.5 !text-[10px]" onClick={() => runAi('cleanup')}><Sparkles size={13} /> AI clean up</Button>
                <Button variant="secondary" className="!py-2.5 !text-[10px]" onClick={() => fillWeather(current.slide)}><CloudSun size={13} /> Refresh weather</Button>
                {draft.slideOpts[slideKey]?.wx && hasLogWeather(current.slide) && (
                  <Button variant="secondary" className="!py-2.5 !text-[10px]" onClick={() => revertWeather(slideKey)}>Use flight log weather</Button>
                )}
              </div>
              <p className="text-[10px] text-slate-500">Without an FSA map, the slide uses the field boundary from your flight log. Several photos on one slide are merged into a single as-applied map.{!ownPhotoUrls(current.slide).length && photoUrlsFor(current.slide).length ? ' The photos are coming from the flight record; pick or upload photos here to override them.' : ''}</p>
              {library.length > 0 && (
                <div className="space-y-1.5">
                  <label className={tw.label}>Choose from photo library (tap to select, up to {PHOTO_KINDS.length})</label>
                  <div className="flex flex-wrap gap-2">
                    {library.map((img) => {
                      const order = (draft.slideOpts[slideKey]?.photoIds || []).indexOf(img.id);
                      return (
                        <div key={img.id} className="relative">
                          <button type="button" onClick={() => togglePick(slideKey, img.id)} className={`relative block rounded-lg overflow-hidden border-2 ${order >= 0 ? 'border-[#9cd33b]' : 'border-slate-700 opacity-70 hover:opacity-100'}`}>
                            <img src={img.dataUrl} alt="" className="h-16 w-16 object-cover block" />
                            {order >= 0 && <span className="absolute top-0.5 left-0.5 bg-[#9cd33b] text-[#020617] text-[10px] font-black rounded-full w-4 h-4 flex items-center justify-center">{order + 1}</span>}
                          </button>
                          <button type="button" title="Crop / flip / edit" onClick={() => setEditing({ type: 'lib', id: img.id, src: img.dataUrl })} className="absolute bottom-1 right-1 bg-slate-950/90 border border-slate-600 rounded p-1 text-[#9cd33b]"><Pencil size={11} /></button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {draft.slideOpts[slideKey]?.excludeKml && (
                <div className="space-y-1"><label className={tw.label}>Why excluded (shown on slide, optional)</label><input className={tw.input} value={draft.slideOpts[slideKey]?.excludeReason || ''} onChange={(e) => patchOpts(slideKey, { excludeReason: e.target.value })} placeholder="e.g. Subdivision and pond removed from the work order" /></div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1"><label className={tw.label}>Billed acres override (optional)</label><input type="number" min="0" step="0.01" className={tw.input} value={draft.slideOpts[slideKey]?.acresOverride ?? ''} onChange={(e) => patchOpts(slideKey, { acresOverride: e.target.value })} placeholder={`Flight log: ${fmt(availableSlides.find((a) => a.key === slideKey)?.acres)} ac`} /></div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1"><label className={tw.label}>Treatment label (optional)</label><input className={tw.input} value={draft.slideOpts[slideKey]?.treatment || ''} onChange={(e) => patchOpts(slideKey, { treatment: e.target.value })} placeholder="Treatment A: Veltyma" /></div>
                <div className="space-y-1"><label className={tw.label}>Notes (optional)</label><input className={tw.input} value={draft.slideOpts[slideKey]?.notes || ''} onChange={(e) => patchOpts(slideKey, { notes: e.target.value })} /></div>
              </div>
              {draft.products.length > 1 && (
                <div className="space-y-1.5">
                  <label className={tw.label}>Products applied on this field</label>
                  <div className="flex flex-wrap gap-3">
                    {draft.products.filter((p) => (current.slide.products || []).includes(p.name)).map((p) => {
                      const off = (p.excluded || []).includes(slideKey);
                      return (
                        <label key={p.name} className="flex items-center gap-2 text-xs text-slate-200">
                          <input type="checkbox" checked={!off} onChange={() => setProduct(p.name, { excluded: off ? p.excluded.filter((k) => k !== slideKey) : [...(p.excluded || []), slideKey] })} /> {p.name}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>
      </div>

      {editing && <ImageEditor src={editing.src} onClose={() => setEditing(null)} onSave={saveEditedImage} />}
      {aiTask && <AiPreview task={aiTask} onClose={() => setAiTask(null)} onAccept={acceptAi} onRetry={() => runAi(aiTask.mode, slides.find((s) => s.key === aiTask.slideKey))} />}

      {manualMapKey && (() => {
        const target = slides.find((s) => s.key === manualMapKey);
        return (
          <FieldMapper
            open
            onClose={() => setManualMapKey(null)}
            onApply={(data) => applyManualAreas(manualMapKey, data)}
            initialLat={target?.coords?.lat}
            initialLon={target?.coords?.lon}
            initialKml={draft.slideOpts[manualMapKey]?.manualKml}
            referenceKml={target?.kml}
          />
        );
      })()}

      {excludeMapKey && (() => {
        const target = slides.find((s) => s.key === excludeMapKey);
        return (
          <FieldMapper
            open
            onClose={() => setExcludeMapKey(null)}
            onApply={(data) => applyExcludedAreas(excludeMapKey, data)}
            initialLat={target?.coords?.lat}
            initialLon={target?.coords?.lon}
            initialKml={draft.slideOpts[excludeMapKey]?.excludeKml}
            referenceKml={target?.kml}
          />
        );
      })()}

      {exporting && (
        <div ref={exportRef} style={{ position: 'fixed', left: -20000, top: 0 }}>
          {deck.map((item, i) => <div key={i} style={{ width: SLIDE_W, height: SLIDE_H }}>{renderSlide(item, true)}</div>)}
        </div>
      )}
    </div>
  );
};

export default CustomerReportTab;
