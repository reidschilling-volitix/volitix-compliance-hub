import React, { useEffect, useMemo, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Plane, Cloud, X, Edit3, Trash2, FileText, ShieldCheck, Download, ChevronUp, ChevronDown, CheckSquare, ClipboardCheck, Map, Eye, Globe, Search, Check } from 'lucide-react';
import { Button, CustomerSelect, FormCard, TableCard, tw } from './ui/components';
import FieldMapper from './FieldMapper';
import AsAppliedPhoto from './AsAppliedPhoto';
import { aircraftRegistrationKey } from '../utils/flightLogBackfill';
import { fetchWeatherWindow, wxSummary } from '../utils/weather';
import L from 'leaflet';
import 'leaflet-draw';
import 'leaflet-draw/dist/leaflet.draw.css';

// Muted green for unassigned field boundary outlines; brand green for active selection
const BOUNDARY_LINE_COLOR = '#6fa354';
const BOUNDARY_SELECTED_COLOR = '#9cd33b';

export const DEFAULT_PFC_ITEMS = [
  { label: 'Battery fully charged & secured', done: true },
  { label: 'Propellers inspected, no damage', done: true },
  { label: 'Spray system primed & calibrated', done: true },
  { label: 'GPS / RTK signal verified', done: true },
  { label: 'Airspace authorization confirmed', done: true },
  { label: 'Wind within operational limits', done: true },
  { label: 'Emergency procedures reviewed', done: true },
  { label: 'Observers & crew briefed', done: true },
];

// Each sub log gets its own color (cycling through the palette) so overlapping groups stay visually distinct
const SUB_LOG_COLORS = ['#9cd33b', '#38bdf8', '#f59e0b', '#a78bfa', '#f472b6', '#2dd4bf', '#fb923c', '#f87171'];
const subLogColorFor = (index = 0) => SUB_LOG_COLORS[index % SUB_LOG_COLORS.length];

// Checkmark badge styled to match the app's brand green / navy accent used elsewhere
const CHECK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#020617" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
const checkmarkDivIcon = L.divIcon({
  html: `<div style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:9999px;background:#9cd33b;box-shadow:0 0 0 2px #020617;">${CHECK_SVG}</div>`,
  className: '',
  iconSize: [24, 24],
  iconAnchor: [12, 12],
});

const subLogBadgeDivIcon = (num, color) => L.divIcon({
  html: `<div style="display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:9999px;background:#020617;border:2px solid ${color};color:${color};font-weight:900;font-size:9px;text-transform:uppercase;letter-spacing:0.06em;box-shadow:0 2px 8px rgba(0,0,0,0.85);white-space:nowrap;"><span>✓</span><span>Log ${num}</span></div>`,
  className: '',
  iconSize: [84, 22],
  iconAnchor: [42, 11],
});

const parseFieldPolygons = (field) => [...String(field.kmlData || '').matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)]
  .map((match) => match[1].trim().split(/\s+/).map((pair) => {
    const [lon, lat] = pair.split(',').map(Number);
    return Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : null;
  }).filter(Boolean))
  .filter((pts) => pts.length > 2);

const getFieldCenter = (field) => {
  const polygons = parseFieldPolygons(field);
  const pts = polygons.flat();
  if (pts.length > 0) {
    const lat = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const lon = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    return [lat, lon];
  }
  const lat = parseFloat(field.finalLat || field.latDec);
  const lon = parseFloat(field.finalLon || field.lonDec);
  return Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : null;
};

// Overview map showing every transferred field at once — click a boundary to select it,
// or draw one or more boxes around clusters of fields to batch-select them for a sub log.
const FieldBoundaryOverviewMap = ({ fields, selectedFieldIds, fieldLogGroups = [], onToggleField, onBoxSelect }) => {
  const mapElementRef = useRef(null);
  const mapRef = useRef(null);
  const layersRef = useRef([]);
  const rectDrawRef = useRef(null);
  const drawModeRef = useRef(false);
  const [drawMode, setDrawMode] = useState(false);

  useEffect(() => {
    if (!mapElementRef.current) return undefined;
    const map = L.map(mapElementRef.current, { zoomControl: true, attributionControl: false });
    mapRef.current = map;
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21 }).addTo(map);
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, pane: 'overlayPane' }).addTo(map);
    rectDrawRef.current = new L.Draw.Rectangle(map, { shapeOptions: { color: '#fbbf24', weight: 3, opacity: 1, fillColor: '#fbbf24', fillOpacity: 0.12, dashArray: '6,6' } });
    map.on(L.Draw.Event.CREATED, (e) => {
      const bounds = e.layer.getBounds();
      const idsInBox = layersRef.current
        .filter((entry) => entry.center && bounds.contains(L.latLng(entry.center[0], entry.center[1])))
        .map((entry) => entry.field.id);
      if (idsInBox.length > 0 && onBoxSelect) onBoxSelect(idsInBox);
      // Stay in draw mode so multiple boxes can be drawn back-to-back for a batch selection
      if (drawModeRef.current) rectDrawRef.current?.enable();
    });
    return () => { map.remove(); mapRef.current = null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Build/rebuild boundary layers only when the field list itself changes — never re-fits the map on selection
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    layersRef.current.forEach(({ polyLayers, markerLayer }) => {
      polyLayers.forEach((l) => map.removeLayer(l));
      if (markerLayer) map.removeLayer(markerLayer);
    });
    layersRef.current = [];
    const bounds = [];
    (fields || []).forEach((field) => {
      const polygons = parseFieldPolygons(field);
      const polyLayers = [];
      if (polygons.length > 0) {
        polygons.forEach((points) => {
          const poly = L.polygon(points, { color: BOUNDARY_LINE_COLOR, weight: 3, opacity: 1, fillColor: BOUNDARY_LINE_COLOR, fillOpacity: 0.15 }).addTo(map);
          poly.on('click', () => onToggleField(field.id));
          poly.bindTooltip(field.name || 'Field');
          polyLayers.push(poly);
          bounds.push(...points);
        });
      } else {
        const lat = parseFloat(field.finalLat || field.latDec);
        const lon = parseFloat(field.finalLon || field.lonDec);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          const marker = L.circleMarker([lat, lon], { radius: 8, color: BOUNDARY_LINE_COLOR, weight: 3, fillColor: BOUNDARY_LINE_COLOR, fillOpacity: 0.6 }).addTo(map);
          marker.on('click', () => onToggleField(field.id));
          marker.bindTooltip(field.name || 'Field');
          polyLayers.push(marker);
          bounds.push([lat, lon]);
        }
      }
      layersRef.current.push({ field, polyLayers, markerLayer: null, center: getFieldCenter(field) });
    });
    if (bounds.length) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 17 });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fields]);

  // Restyle boundary colors and markers on selection/sub-log changes without resetting map zoom/pan
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    layersRef.current.forEach((entry) => {
      const subLogIdx = (fieldLogGroups || []).findIndex((g) => (g.fieldIds || []).includes(entry.field.id));
      const isAssigned = subLogIdx >= 0;
      const isSelected = selectedFieldIds.includes(entry.field.id);
      const assignedColor = isAssigned ? subLogColorFor(subLogIdx) : null;
      const color = isAssigned ? assignedColor : isSelected ? BOUNDARY_SELECTED_COLOR : BOUNDARY_LINE_COLOR;
      const weight = isAssigned ? 3 : isSelected ? 4 : 3;
      const fillOpacity = isAssigned ? 0.35 : isSelected ? 0.35 : 0.15;

      entry.polyLayers.forEach((layer) => {
        if (layer.setStyle) layer.setStyle({ color, weight, fillColor: color, fillOpacity });
        if (isAssigned) {
          layer.unbindTooltip();
          layer.bindTooltip(`${entry.field.name || 'Field'} (Log ${subLogIdx + 1})`);
        } else {
          layer.unbindTooltip();
          layer.bindTooltip(entry.field.name || 'Field');
        }
      });

      if (entry.markerLayer) {
        map.removeLayer(entry.markerLayer);
        entry.markerLayer = null;
      }

      if (isAssigned && entry.center) {
        entry.markerLayer = L.marker(entry.center, { icon: subLogBadgeDivIcon(subLogIdx + 1, assignedColor), interactive: true }).addTo(map);
        entry.markerLayer.on('click', () => onToggleField(entry.field.id));
      } else if (isSelected && entry.center) {
        entry.markerLayer = L.marker(entry.center, { icon: checkmarkDivIcon, interactive: true }).addTo(map);
        entry.markerLayer.on('click', () => onToggleField(entry.field.id));
      }
    });
  }, [selectedFieldIds, fieldLogGroups, fields]);

  const toggleDrawMode = () => {
    if (!rectDrawRef.current) return;
    const next = !drawMode;
    drawModeRef.current = next;
    setDrawMode(next);
    if (next) rectDrawRef.current.enable();
    else rectDrawRef.current.disable();
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <span className="text-[9px] text-slate-500 font-bold uppercase tracking-widest">Click a field boundary to select it, or draw boxes to batch-select several</span>
        <button
          type="button"
          onClick={toggleDrawMode}
          className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border transition-colors ${drawMode ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]' : 'bg-slate-900 text-[#9cd33b] border-[#9cd33b]/30 hover:bg-slate-800'}`}
        >
          <CheckSquare size={12} /> {drawMode ? 'Done Drawing Boxes' : 'Draw Boxes to Batch-Select'}
        </button>
      </div>
      {drawMode && (
        <p className="text-[9px] text-amber-400 font-bold uppercase tracking-widest">Click and drag on the map to draw a box. Draw as many as you need, then click "Done Drawing Boxes".</p>
      )}
      <div ref={mapElementRef} className="h-64 w-full rounded-2xl overflow-hidden border border-slate-700" />
    </div>
  );
};

const FieldBoundaryPreview = ({ field, selected, assignedSubLogNum, assignedColor }) => {
  const mapElementRef = useRef(null);
  const mapRef = useRef(null);

  useEffect(() => {
    if (!mapElementRef.current) return undefined;
    const map = L.map(mapElementRef.current, { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, touchZoom: false });
    mapRef.current = map;
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21 }).addTo(map);
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, pane: 'overlayPane' }).addTo(map);
    const bounds = [];
    const isAssigned = assignedSubLogNum !== undefined && assignedSubLogNum !== null;
    const color = isAssigned ? (assignedColor || '#38bdf8') : selected ? BOUNDARY_SELECTED_COLOR : BOUNDARY_LINE_COLOR;
    const coordinateMatches = [...String(field.kmlData || '').matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
    coordinateMatches.forEach((match) => {
      const points = match[1].trim().split(/\s+/).map((pair) => {
        const [lon, lat] = pair.split(',').map(Number);
        return Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : null;
      }).filter(Boolean);
      if (points.length > 2) {
        L.polygon(points, { color, weight: isAssigned || selected ? 4 : 3, opacity: 1, fillColor: color, fillOpacity: isAssigned || selected ? 0.35 : 0.2 }).addTo(map);
        bounds.push(...points);
      }
    });
    if (isAssigned && bounds.length) {
      const centerLat = bounds.reduce((s, p) => s + p[0], 0) / bounds.length;
      const centerLon = bounds.reduce((s, p) => s + p[1], 0) / bounds.length;
      L.marker([centerLat, centerLon], { icon: subLogBadgeDivIcon(assignedSubLogNum, color), interactive: false }).addTo(map);
    } else if (selected && bounds.length) {
      const centerLat = bounds.reduce((s, p) => s + p[0], 0) / bounds.length;
      const centerLon = bounds.reduce((s, p) => s + p[1], 0) / bounds.length;
      L.marker([centerLat, centerLon], { icon: checkmarkDivIcon, interactive: false }).addTo(map);
    }
    if (bounds.length) map.fitBounds(bounds, { padding: [8, 8], maxZoom: 16 });
    else map.setView([parseFloat(field.finalLat || field.latDec) || 39.82, parseFloat(field.finalLon || field.lonDec) || -98.57], 12);
    return () => { map.remove(); mapRef.current = null; };
  }, [field, selected, assignedSubLogNum, assignedColor]);

  return <div ref={mapElementRef} className="h-24 w-full rounded-lg overflow-hidden border border-slate-700" />;
};
const FlightLogMapPreview = ({ log }) => {
  const mapElementRef = useRef(null);

  useEffect(() => {
    if (!mapElementRef.current) return undefined;
    const map = L.map(mapElementRef.current, { zoomControl: true, attributionControl: false });
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21 }).addTo(map);
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, pane: 'overlayPane' }).addTo(map);

    const bounds = [];
    const coordinateMatches = [...String(log.kmlData || '').matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
    coordinateMatches.forEach((match) => {
      const points = match[1].trim().split(/\s+/).map((pair) => {
        const [longitude, latitude] = pair.split(',').map(Number);
        return Number.isFinite(latitude) && Number.isFinite(longitude) ? [latitude, longitude] : null;
      }).filter(Boolean);
      if (points.length > 2) {
        L.polygon(points, { color: BOUNDARY_SELECTED_COLOR, weight: 4, fillColor: BOUNDARY_SELECTED_COLOR, fillOpacity: 0.25 }).addTo(map);
        bounds.push(...points);
      }
    });

    if (bounds.length) {
      map.fitBounds(bounds, { padding: [30, 30], maxZoom: 17 });
    } else {
      const latitude = Number(log.finalLat ?? log.latDec);
      const longitude = Number(log.finalLon ?? log.lonDec);
      if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        L.marker([latitude, longitude]).addTo(map);
        map.setView([latitude, longitude], 15);
      } else {
        map.setView([39.82, -98.57], 4);
      }
    }

    window.setTimeout(() => map.invalidateSize(), 0);
    return () => map.remove();
  }, [log]);

  return <div ref={mapElementRef} className="h-[28rem] w-full rounded-2xl overflow-hidden border border-slate-700" />;
};

const formatPhone = (value) => {
  const digits = value.replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
};

const defaultCustomerState = {
  name: '',
  contactName: '',
  email: '',
  phone: '',
  address: '',
  city: '',
  state: '',
  zip: '',
  notes: '',
  assignedTo: []
};

const defaultProductState = {
  name: '',
  defaultRate: '',
  inventory: '',
  description: ''
};

const MissionLogTab = ({ logs, notams, fleet, customers, products, crops, workOrders = [], currentTenantId, isEditing, state, setState, defaultState, onCancel, onSubmit, onBulkQueue, onDelete, onAssignAircraft, onAssignPic, kmlRef, handleKml, notify }) => {
  const [inlineCustomer, setInlineCustomer] = useState(false);
  const [aircraftPickerLogId, setAircraftPickerLogId] = useState(null);
  const [picPickerLogId, setPicPickerLogId] = useState(null);
  const [mapPreviewLog, setMapPreviewLog] = useState(null);
  const [newCustData, setNewCustData] = useState(defaultCustomerState);
  const [inlineProduct, setInlineProduct] = useState(false);
  const [newProdData, setNewProdData] = useState(defaultProductState);
  const [pasteVal, setPasteVal] = useState('');
  const [showChecklist, setShowChecklist] = useState(false);
  const [sortField, setSortField] = useState('date');
  const [sortDir, setSortDir] = useState('desc');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [showFieldMapper, setShowFieldMapper] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [customCrops, setCustomCrops] = useState(() => {
    try { return JSON.parse(localStorage.getItem('sprayops_custom_crops') || '[]'); } catch (_) { return []; }
  });
  const [sprayTemplates, setSprayTemplates] = useState(() => {
    try { return JSON.parse(localStorage.getItem('sprayops_spray_templates') || '[]'); } catch (_) { return []; }
  });
  const [showBulkPanel, setShowBulkPanel] = useState(false);
  const [bulkSelectedIds, setBulkSelectedIds] = useState([]);
  const [selectedSourceFieldIds, setSelectedSourceFieldIds] = useState([]);

  const toggleBulkSelection = (id) => {
    setBulkSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const startBulkQueue = () => {
    const selectedOrders = workOrders.filter((workOrder) => bulkSelectedIds.includes(workOrder.id));
    if (selectedOrders.length === 0) return notify('Select at least one pending work order to start.', 'error');
    onBulkQueue(selectedOrders);
    setBulkSelectedIds([]);
    setShowBulkPanel(false);
  };

  const applySprayTemplate = (templateId) => {
    const template = sprayTemplates.find((item) => item.id === templateId);
    if (!template) return;
    setState({ ...state, ...template.settings });
  };

  const saveSprayTemplate = () => {
    const name = window.prompt('Template name');
    if (!name?.trim()) return;
    const template = {
      id: `template-${Date.now()}`,
      name: name.trim(),
      settings: {
        targetPest: state.targetPest,
        nozzleDesc: state.nozzleDesc,
        targetDistance: state.targetDistance,
        swathWidth: state.swathWidth,
        pumpPressure: state.pumpPressure,
        travelSpeed: state.travelSpeed,
        speedUnit: state.speedUnit,
        driftPractices: state.driftPractices,
        appRate: state.appRate,
      },
    };
    const nextTemplates = [...sprayTemplates, template];
    setSprayTemplates(nextTemplates);
    localStorage.setItem('sprayops_spray_templates', JSON.stringify(nextTemplates));
    notify(`Saved spray template "${template.name}".`, 'success');
  };

  const renameSprayTemplate = (templateId) => {
    const template = sprayTemplates.find((item) => item.id === templateId);
    if (!template) return;
    const name = window.prompt('Rename template', template.name);
    if (!name?.trim() || name.trim() === template.name) return;
    const nextTemplates = sprayTemplates.map((item) => item.id === templateId ? { ...item, name: name.trim() } : item);
    setSprayTemplates(nextTemplates);
    localStorage.setItem('sprayops_spray_templates', JSON.stringify(nextTemplates));
    notify(`Renamed template to "${name.trim()}".`, 'success');
  };

  const updateSprayTemplateFromCurrent = (templateId) => {
    const template = sprayTemplates.find((item) => item.id === templateId);
    if (!template) return;
    if (!window.confirm(`Update "${template.name}" with the current spray settings?`)) return;
    const nextTemplates = sprayTemplates.map((item) => item.id === templateId ? {
      ...item,
      settings: {
        targetPest: state.targetPest,
        nozzleDesc: state.nozzleDesc,
        targetDistance: state.targetDistance,
        swathWidth: state.swathWidth,
        pumpPressure: state.pumpPressure,
        travelSpeed: state.travelSpeed,
        speedUnit: state.speedUnit,
        driftPractices: state.driftPractices,
        appRate: state.appRate,
      },
    } : item);
    setSprayTemplates(nextTemplates);
    localStorage.setItem('sprayops_spray_templates', JSON.stringify(nextTemplates));
    notify(`Updated template "${template.name}".`, 'success');
  };

  const deleteSprayTemplate = (templateId) => {
    const template = sprayTemplates.find((item) => item.id === templateId);
    if (!template) return;
    if (!window.confirm(`Delete spray template "${template.name}"? This cannot be undone.`)) return;
    const nextTemplates = sprayTemplates.filter((item) => item.id !== templateId);
    setSprayTemplates(nextTemplates);
    localStorage.setItem('sprayops_spray_templates', JSON.stringify(nextTemplates));
    notify(`Deleted template "${template.name}".`, 'success');
  };

  const selectTransferredField = (fieldId) => {
    if (fieldId === 'all') {
      setState({
        ...state,
        activeSourceFieldId: 'all',
        isFieldLog: false,
        sourceFieldIds: (state.sourceFields || []).map((field) => field.id).filter(Boolean),
        locationName: state.combinedLocationName || state.locationName,
        totalAcreage: state.combinedAcreage || state.totalAcreage,
        treatedAcreage: state.combinedAcreage || state.treatedAcreage,
        kmlData: state.combinedKmlData || state.kmlData,
        kmlFileName: state.combinedKmlFileName || state.kmlFileName,
        latDec: state.combinedLat || state.latDec,
        lonDec: state.combinedLon || state.lonDec,
        latDecDir: state.combinedLatDir || state.latDecDir,
        lonDecDir: state.combinedLonDir || state.lonDecDir,
      });
      return;
    }
    const field = (state.sourceFields || []).find((item) => item.id === fieldId);
    if (!field) return;
    const lat = parseFloat(field.finalLat || field.latDec);
    const lon = parseFloat(field.finalLon || field.lonDec);
    setState({
      ...state,
      activeSourceFieldId: fieldId,
      isFieldLog: true,
      sourceFieldIds: [fieldId],
      locationName: field.name || state.locationName,
      totalAcreage: field.acres || '',
      treatedAcreage: field.acres || '',
      kmlData: field.kmlData || null,
      kmlFileName: field.kmlFileName || field.name || '',
      latDec: Number.isFinite(lat) ? Math.abs(lat).toFixed(6) : '',
      lonDec: Number.isFinite(lon) ? Math.abs(lon).toFixed(6) : '',
      latDecDir: lat < 0 ? 'S' : 'N',
      lonDecDir: lon < 0 ? 'W' : 'E',
    });
  };

  const toggleSourceFieldSelection = (fieldId) => {
    const assignedGroupIndex = (state.fieldLogGroups || []).findIndex((g) => (g.fieldIds || []).includes(fieldId));
    if (assignedGroupIndex >= 0) {
      if (notify) notify(`This field is already assigned to Log ${assignedGroupIndex + 1}. Remove that log below if you want to reassign it.`, 'info');
      return;
    }
    setSelectedSourceFieldIds((prev) => (prev.includes(fieldId) ? prev.filter((id) => id !== fieldId) : [...prev, fieldId]));
  };

  const selectFieldIdsFromBox = (ids) => {
    const assignedIds = new Set((state.fieldLogGroups || []).flatMap((g) => g.fieldIds || []));
    const unassignedOnly = ids.filter((id) => !assignedIds.has(id));
    if (unassignedOnly.length === 0 && ids.length > 0) {
      if (notify) notify('All fields in the selected box are already assigned to logs.', 'info');
      return;
    }
    setSelectedSourceFieldIds((prev) => Array.from(new Set([...prev, ...unassignedOnly])));
  };

  const createFieldSubLog = () => {
    const selectedFields = (state.sourceFields || []).filter((field) => selectedSourceFieldIds.includes(field.id));
    if (selectedFields.length === 0) return notify('Select one or more field boundaries first.', 'error');
    const assignedIds = new Set((state.fieldLogGroups || []).flatMap((group) => group.fieldIds));
    if (selectedFields.some((field) => assignedIds.has(field.id))) return notify('A selected field is already assigned to another log.', 'error');
    const acreage = selectedFields.reduce((sum, field) => sum + (parseFloat(field.acres) || 0), 0);
    // Prefer each field's KML-derived centroid (getFieldCenter) since transferred fields often
    // only carry boundary data, not a standalone finalLat/finalLon — falling straight to those
    // fields left sub logs defaulting to 0,-0 whenever a field had boundary data but no explicit lat/lon.
    const centers = selectedFields.map((field) => getFieldCenter(field)).filter((center) => center && Number.isFinite(center[0]) && Number.isFinite(center[1]));
    const lat = centers.length ? centers.reduce((sum, center) => sum + center[0], 0) / centers.length : 0;
    const lon = centers.length ? centers.reduce((sum, center) => sum + center[1], 0) / centers.length : 0;
    const group = {
      id: `sublog-${Date.now()}`,
      fieldIds: selectedFields.map((field) => field.id),
      fieldName: selectedFields.map((field) => field.name).join(' + '),
      acres: acreage.toFixed(2),
      kmlData: selectedFields.map((field) => field.kmlData).filter(Boolean).join('\n'),
      latDec: Math.abs(lat).toFixed(6),
      lonDec: Math.abs(lon).toFixed(6),
      latDecDir: lat < 0 ? 'S' : 'N',
      lonDecDir: lon < 0 ? 'W' : 'E',
      date: state.date || '', startTime: state.startTime || '', endTime: state.endTime || '',
      windSpeed: '', windDirection: 'N', temp: '', tempUnit: 'F', humidity: '', windGustOnSite: '',
      selectedAircraft: [],
    };
    setState({ ...state, fieldLogGroups: [...(state.fieldLogGroups || []), group] });
    setSelectedSourceFieldIds([]);
  };

  const updateFieldSubLog = (id, patch) => setState({ ...state, fieldLogGroups: (state.fieldLogGroups || []).map((group) => group.id === id ? { ...group, ...patch } : group) });
  const removeFieldSubLog = (id) => setState({ ...state, fieldLogGroups: (state.fieldLogGroups || []).filter((group) => group.id !== id) });

  const fillSubLogWeather = async (group) => {
    if (!group.date || !group.startTime || !group.latDec || !group.lonDec) return notify('Add the log date, start time, and field boundary first.', 'error');
    const lat = parseFloat(group.latDec) * (group.latDecDir === 'S' ? -1 : 1);
    const lon = parseFloat(group.lonDec) * (group.lonDecDir === 'W' ? -1 : 1);
    try {
      const wx = await fetchWeatherWindow({ lat, lon }, group.date, group.startTime, group.endTime);
      updateFieldSubLog(group.id, wx);
      notify(`Weather filled for ${group.fieldName}.`, 'success');
    } catch (_) {
      notify('Weather was unavailable for this field and time.', 'error');
    }
  };

  const toggleSelect = (id) => setSelectedIds((prev) => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
  const toggleAll = (ids) => setSelectedIds((prev) => prev.size === ids.length ? new Set() : new Set(ids));
  const handleBulkDelete = () => {
    if (!window.confirm(`Are you sure you want to delete ${selectedIds.size} flight log${selectedIds.size !== 1 ? 's' : ''}? This cannot be undone.`)) return;
    selectedIds.forEach((id) => onDelete('flight_logs', id));
    setSelectedIds(new Set());
    notify(`${selectedIds.size} flight log${selectedIds.size !== 1 ? 's' : ''} deleted.`, 'success');
  };

  const toggleSort = (field) => {
    if (sortField === field) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortField(field); setSortDir('asc'); }
  };

  const sortedLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    let arr = q
      ? logs.filter((l) =>
          (l.customer || '').toLowerCase().includes(q) ||
          (l.chemical || '').toLowerCase().includes(q) ||
          (l.locationName || '').toLowerCase().includes(q) ||
          (l.date || '').includes(q)
        )
      : [...logs];
    const dir = sortDir === 'asc' ? 1 : -1;
    arr.sort((a, b) => {
      let va, vb;
      switch (sortField) {
        case 'date': va = a.date || ''; vb = b.date || ''; break;
        case 'customer': va = (a.customer || '').toLowerCase(); vb = (b.customer || '').toLowerCase(); break;
        case 'chemical': va = (a.chemical || '').toLowerCase(); vb = (b.chemical || '').toLowerCase(); break;
        case 'acres': va = parseFloat(a.treatedAcreage || a.totalAcreage) || 0; vb = parseFloat(b.treatedAcreage || b.totalAcreage) || 0; return (va - vb) * dir;
        default: return 0;
      }
      return va < vb ? -dir : va > vb ? dir : 0;
    });
    return arr;
  }, [logs, sortField, sortDir, search]);

  const SortIcon = ({ field }) => {
    if (sortField !== field) return null;
    return sortDir === 'asc' ? <ChevronUp size={10} className="inline ml-1" /> : <ChevronDown size={10} className="inline ml-1" />;
  };
  const [parsedSuccess, setParsedSuccess] = useState(false);

  // Auto-populate spray settings on new form open from last-used values
  useEffect(() => {
    if (isEditing) return; // don't overwrite when editing an existing log
    try {
      const last = JSON.parse(localStorage.getItem('sprayops_last_spray_settings') || 'null');
      if (!last) return;
      setState(prev => ({
        ...prev,
        whatWasTreated: last.whatWasTreated || prev.whatWasTreated,
        nozzleDesc: last.nozzleDesc || prev.nozzleDesc,
        targetDistance: last.targetDistance || prev.targetDistance,
        swathWidth: last.swathWidth || prev.swathWidth,
        pumpPressure: last.pumpPressure || prev.pumpPressure,
        travelSpeed: last.travelSpeed || prev.travelSpeed,
        speedUnit: last.speedUnit || prev.speedUnit,
        driftPractices: last.driftPractices || prev.driftPractices,
        targetPest: last.targetPest || prev.targetPest,
      }));
      // Refresh custom crops list in case new ones were added
      const saved = JSON.parse(localStorage.getItem('sprayops_custom_crops') || '[]');
      setCustomCrops(saved);
    } catch (_) {}
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-calc flight time from start/end when form loads with both set
  useEffect(() => {
    if (isEditing && state.startTime && state.endTime && String(state.startTime).includes(':') && String(state.endTime).includes(':')) {
      const [sh, sm] = state.startTime.split(':').map(Number);
      const [eh, em] = state.endTime.split(':').map(Number);
      if (!isNaN(sh) && !isNaN(sm) && !isNaN(eh) && !isNaN(em)) {
        let diff = (eh * 60 + em) - (sh * 60 + sm);
        if (diff < 0) diff += 1440;
        if (diff > 0) {
          const hrs = (diff / 60).toFixed(1);
          if (state.flightTimeValue !== hrs) {
            setState(prev => ({ ...prev, flightTimeValue: hrs, flightTimeUnit: 'Hours', flightTimeMinutes: String(diff) }));
          }
        }
      }
    }
  }, [isEditing]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCoordPaste = (e) => {
    const val = e.target.value;
    setPasteVal(val);
    const str = val.trim().toUpperCase();
    // DMS format: 38°31'49.64"N 90°14'13.92"W
    const dmsRegex = /(\d+)[^\d]+(\d+)[^\d]+([\d.]+)[^\dNS]*([NS])[^\d]*(\d+)[^\d]+(\d+)[^\d]+([\d.]+)[^\dEW]*([EW])/;
    const dmsMatch = str.match(dmsRegex);
    if (dmsMatch) {
      const latDecVal = (parseInt(dmsMatch[1]) + parseInt(dmsMatch[2]) / 60 + parseFloat(dmsMatch[3]) / 3600).toFixed(6);
      const lonDecVal = (parseInt(dmsMatch[5]) + parseInt(dmsMatch[6]) / 60 + parseFloat(dmsMatch[7]) / 3600).toFixed(6);
      const newLatDMS = { d: dmsMatch[1], m: dmsMatch[2], s: dmsMatch[3], dir: dmsMatch[4] };
      const newLonDMS = { d: dmsMatch[5], m: dmsMatch[6], s: dmsMatch[7], dir: dmsMatch[8] };
      setState((prev) => ({ ...prev, coordType: 'DMS', latDMS: newLatDMS, lonDMS: newLonDMS, latDec: latDecVal, latDecDir: dmsMatch[4], lonDec: lonDecVal, lonDecDir: dmsMatch[8] }));
      setParsedSuccess(true);
      setTimeout(() => setParsedSuccess(false), 3000);
      return;
    }
    // Decimal format: 38.530456, -90.237200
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
      setState((prev) => ({ ...prev, coordType: 'Decimal', latDec: newLatDec, latDecDir: newLatDecDir, lonDec: newLonDec, lonDecDir: newLonDecDir, latDMS: newLatDMS, lonDMS: newLonDMS }));
      setParsedSuccess(true);
      setTimeout(() => setParsedSuccess(false), 3000);
    }
  };

  // Auto-calculate GPM from GPA × swath × speed
  useEffect(() => {
    const gpa = parseFloat(state.appRate);
    const swath = parseFloat(state.swathWidth);
    const speed = parseFloat(state.travelSpeed);
    if (!gpa || !swath || !speed) return;
    const speedFtPerMin = state.speedUnit === 'ft/sec' ? speed * 60 : speed * 88; // mph × 88 = ft/min
    const gpm = (gpa * swath * speedFtPerMin) / 43560;
    setState(s => ({ ...s, pumpPressure: gpm.toFixed(2) }));
  }, [state.appRate, state.swathWidth, state.travelSpeed, state.speedUnit]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchWeather = async () => {
    if (!state.date || !state.startTime) return notify("Please enter a Date and Start Time first.", "error");

    let lat = parseFloat(state.latDec), lon = parseFloat(state.lonDec);
    if (state.coordType === 'DMS') {
      lat = (parseFloat(state.latDMS.d || 0) + parseFloat(state.latDMS.m || 0) / 60 + parseFloat(state.latDMS.s || 0) / 3600) * (state.latDMS.dir === 'S' ? -1 : 1);
      lon = (parseFloat(state.lonDMS.d || 0) + parseFloat(state.lonDMS.m || 0) / 60 + parseFloat(state.lonDMS.s || 0) / 3600) * (state.lonDMS.dir === 'W' ? -1 : 1);
    }
    if (isNaN(lat) || isNaN(lon) || lat === 0 || lon === 0) return notify("Enter valid coordinates first to auto-fill weather.", "error");

    notify("Fetching historical weather data...", "info");
    try {
      const wx = await fetchWeatherWindow({ lat, lon }, state.date, state.startTime, state.endTime);
      setState(prev => ({ ...prev, ...wx }));
      notify(`Weather auto-filled for ${state.date} ${state.startTime}${state.endTime ? `–${state.endTime}` : ''}!`, "success");
    } catch (err) {
      console.error(err);
      notify("Failed to fetch weather. Date might be too far in the future or invalid.", "error");
    }
  };

  // A saved log (vs. a brand-new blank form) can edit its aircraft/coordinates/weather directly.
  const isSavedLog = !!state.id && logs.some((log) => log.id === state.id);
  const visibleSourceFields = useMemo(() => {
    if (!Array.isArray(state.sourceFields)) return [];
    if (!state.isFieldLog || !Array.isArray(state.sourceFieldIds) || state.sourceFieldIds.length === 0) return state.sourceFields;
    const sourceFieldIds = new Set(state.sourceFieldIds);
    return state.sourceFields.filter((field) => sourceFieldIds.has(field.id));
  }, [state.sourceFields, state.sourceFieldIds, state.isFieldLog]);

  if (isEditing) {
    return (
      <FormCard
        title={state.id ? 'Edit Mission Record' : 'Log New Mission'}
        icon={Plane}
        onSubmit={(e) => onSubmit(e, inlineCustomer ? newCustData : null, inlineProduct ? newProdData : null, false)}
        onCancel={onCancel}
        submitLabel="Save Mission"
        onSecondarySubmit={() => onSubmit(null, inlineCustomer ? newCustData : null, inlineProduct ? newProdData : null, true)}
        secondarySubmitLabel="✉ Email Mission to Dispatcher"
      >
        <div className="space-y-12">
          <div className="space-y-6">
          <h3 className="text-[#9cd33b] font-black uppercase text-[10px] tracking-widest border-b border-slate-800 pb-2">Logistics & Fleet</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 min-w-0">
            <div className="lg:col-span-4 max-w-xl w-full mx-auto text-center">
              <CustomerSelect
                label="Customer"
                buttonClassName="justify-center text-center font-black text-[#9cd33b] border-[#9cd33b]/40"
                value={inlineCustomer ? '' : state.customer}
                customers={customers}
                onAddNew={() => setInlineCustomer(true)}
                onChange={(name) => {
                  setInlineCustomer(false);
                  setState({ ...state, customer: name });
                }}
                required={!inlineCustomer}
              />
            </div>

            <div className="space-y-2 lg:col-span-4 max-w-xl w-full mx-auto text-center">
              <label className={tw.label}>PIC</label>
              <select
                className={`${tw.input} text-center font-black text-[#9cd33b] border-[#9cd33b]/40`}
                value={state.picName || ''}
                onChange={(e) => setState({ ...state, picName: e.target.value })}
              >
                <option className="bg-slate-900" value="">Unassigned</option>
                <option className="bg-slate-900" value="Reid">Reid</option>
                <option className="bg-slate-900" value="Evan">Evan</option>
              </select>
            </div>

            <div className="space-y-2 lg:col-span-4">
              <label className={tw.label}>Field / Map Title</label>
              <input
                className={tw.input}
                value={state.locationName || ''}
                onChange={(e) => {
                  const locationName = e.target.value;
                  setState((prev) => ({
                    ...prev,
                    locationName,
                    sourceFields: (prev.sourceFields || []).map((field) => field.id?.startsWith('drawn-field-') ? { ...field, name: locationName || 'Drawn Field' } : field),
                  }));
                }}
                placeholder="e.g. North 40 Soybeans"
              />
            </div>

            {inlineCustomer && (
              <div className="lg:col-span-4 p-6 bg-slate-950 border border-[#9cd33b]/50 rounded-2xl space-y-4 min-w-0 mt-2">
                <div className="flex justify-between items-center border-b border-slate-800 pb-4 mb-2">
                  <span className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest truncate pr-2">New Customer Profile</span>
                  <button onClick={() => setInlineCustomer(false)} className={`${tw.btnBase} ${tw.btnSecondary} py-2 px-3 shrink-0`}><X size={14} /></button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2"><label className={tw.label}>Company/Farm Name</label><input className={tw.input} value={newCustData.name} onChange={e => setNewCustData({ ...newCustData, name: e.target.value })} required /></div>
                  <div className="space-y-2"><label className={tw.label}>Contact Name</label><input className={tw.input} value={newCustData.contactName} onChange={e => setNewCustData({ ...newCustData, contactName: e.target.value })} /></div>
                  <div className="space-y-2"><label className={tw.label}>Email</label><input type="email" className={tw.input} value={newCustData.email} onChange={e => setNewCustData({ ...newCustData, email: e.target.value })} /></div>
                  <div className="space-y-2"><label className={tw.label}>Phone</label><input type="tel" placeholder="(555) 123-4567" className={tw.input} value={newCustData.phone} onChange={e => setNewCustData({ ...newCustData, phone: formatPhone(e.target.value) })} /></div>
                  <div className="md:col-span-2 space-y-2"><label className={tw.label}>Address</label><input className={tw.input} value={newCustData.address} onChange={e => setNewCustData({ ...newCustData, address: e.target.value })} /></div>
                  <div className="space-y-2"><label className={tw.label}>City</label><input className={tw.input} value={newCustData.city} onChange={e => setNewCustData({ ...newCustData, city: e.target.value })} /></div>
                  <div className="flex gap-4"><div className="flex-1 min-w-0 space-y-2"><label className={tw.label}>State</label><input className={tw.input} value={newCustData.state} onChange={e => setNewCustData({ ...newCustData, state: e.target.value })} /></div><div className="flex-1 min-w-0 space-y-2"><label className={tw.label}>Zip</label><input className={tw.input} value={newCustData.zip} onChange={e => setNewCustData({ ...newCustData, zip: e.target.value })} /></div></div>
                  <div className="md:col-span-2 space-y-2"><label className={tw.label}>Notes</label><textarea rows={4} className={`${tw.input} resize-vertical`} value={newCustData.notes} onChange={e => setNewCustData({ ...newCustData, notes: e.target.value })} /></div>
                </div>
              </div>
            )}

            <div className="lg:col-span-4 bg-slate-950 p-6 rounded-3xl border border-slate-800 space-y-4 min-w-0 mt-2">
              {visibleSourceFields.length > 0 && (
                <div className="space-y-3 pt-2 border-t border-slate-800">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <label className={tw.label}>Transferred Field Boundaries</label>
                    <span className="text-[9px] text-slate-500 font-bold uppercase tracking-widest">Click maps to select fields for a log</span>
                  </div>
                  <FieldBoundaryOverviewMap
                    fields={visibleSourceFields}
                    selectedFieldIds={selectedSourceFieldIds}
                    fieldLogGroups={state.fieldLogGroups || []}
                    onToggleField={toggleSourceFieldSelection}
                    onBoxSelect={selectFieldIdsFromBox}
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {visibleSourceFields.map((field, index) => {
                      const assignedGroupIndex = (state.fieldLogGroups || []).findIndex((g) => (g.fieldIds || []).includes(field.id));
                      const isAssigned = assignedGroupIndex >= 0;
                      const isSelected = selectedSourceFieldIds.includes(field.id);
                      const subLogColor = isAssigned ? subLogColorFor(assignedGroupIndex) : null;

                      // Assigned fields are tinted with their sub log's own color; a plain selection stays brand green
                      let cardBorderClass = 'border-slate-800 hover:border-slate-600';
                      let cardBgClass = 'bg-slate-900';
                      let cardStyle = {};
                      if (isAssigned) {
                        cardBorderClass = 'border-2 ring-2';
                        cardStyle = { borderColor: subLogColor, boxShadow: `0 0 0 2px ${subLogColor}80`, backgroundColor: `${subLogColor}1a` };
                      } else if (isSelected) {
                        cardBorderClass = 'border-[#9cd33b] ring-2 ring-[#9cd33b]/50 border-2';
                        cardBgClass = 'bg-[#9cd33b]/10';
                      }

                      return (
                        <button
                          key={field.id || `${field.name}-${index}`}
                          type="button"
                          onClick={() => toggleSourceFieldSelection(field.id)}
                          style={cardStyle}
                          className={`relative text-left rounded-xl p-2.5 min-w-0 transition-all ${cardBgClass} ${cardBorderClass}`}
                        >
                          {isAssigned && (
                            <span
                              className="absolute -top-2 -right-2 z-10 flex items-center gap-1 px-2 py-0.5 rounded-full text-[#020617] text-[8px] font-black uppercase tracking-widest shadow-lg ring-2 ring-[#020617]"
                              style={{ backgroundColor: subLogColor }}
                            >
                              <Check size={10} strokeWidth={3} /> Log {assignedGroupIndex + 1}
                            </span>
                          )}
                          {!isAssigned && isSelected && (
                            <span className="absolute -top-2 -right-2 z-10 flex items-center justify-center w-6 h-6 rounded-full bg-[#9cd33b] text-[#020617] shadow-lg ring-2 ring-[#020617]">
                              <Check size={14} strokeWidth={3} />
                            </span>
                          )}
                          <p className="text-[9px] font-black uppercase tracking-widest text-slate-300 truncate mb-2">{field.name || `Field ${index + 1}`} · {field.acres || 0} AC</p>
                          <FieldBoundaryPreview
                            field={field}
                            selected={isSelected}
                            assignedSubLogNum={isAssigned ? assignedGroupIndex + 1 : null}
                            assignedColor={subLogColor}
                          />
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex justify-end"><button type="button" onClick={createFieldSubLog} className="px-3 py-2 rounded-xl bg-[#9cd33b] text-[#020617] text-[9px] font-black uppercase tracking-widest">Create Log ({selectedSourceFieldIds.length})</button></div>
                  {(state.fieldLogGroups || []).map((group, index) => {
                    const groupColor = subLogColorFor(index);
                    return (
                    <div key={group.id} className="bg-slate-900 rounded-xl p-3 space-y-3 border-2" style={{ borderColor: `${groupColor}4d` }}>
                      <div className="flex items-center justify-between gap-3"><p className="text-[10px] font-black uppercase tracking-widest truncate" style={{ color: groupColor }}>Log {index + 1}: {group.fieldName} · {group.acres} AC</p><button type="button" onClick={() => removeFieldSubLog(group.id)} className="p-1 text-red-400"><X size={14} /></button></div>
                      <div className="space-y-1.5">
                        <label className="text-[8px] font-black uppercase tracking-widest text-slate-500">Aircraft Deployed (this log)</label>
                        <div className="flex flex-wrap gap-1.5">
                          {fleet.map((d, i) => {
                            const droneId = d.id || `Unknown-${i}`;
                            const isSelected = (group.selectedAircraft || []).includes(droneId);
                            return (
                              <button
                                key={i}
                                type="button"
                                onClick={() => {
                                  const cur = group.selectedAircraft || [];
                                  const newSelection = cur.includes(droneId) ? cur.filter((a) => a !== droneId) : [...cur, droneId];
                                  updateFieldSubLog(group.id, { selectedAircraft: newSelection });
                                }}
                                className={`px-2.5 py-1.5 rounded-lg border text-[9px] font-black uppercase tracking-widest transition-all truncate max-w-full ${
                                  isSelected
                                    ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]'
                                    : 'bg-slate-950 border-slate-800 text-slate-500 hover:border-[#9cd33b]/50'
                                }`}
                              >
                                {String(droneId)}
                              </button>
                            );
                          })}
                          {fleet.length === 0 && <p className="text-[9px] text-slate-500 font-bold uppercase tracking-widest">No aircraft in fleet.</p>}
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div className="space-y-1"><label className="text-[8px] font-black uppercase tracking-widest text-slate-500">Latitude</label><div className="flex gap-1"><input type="number" step="any" className={tw.input} value={group.latDec} onChange={(e) => updateFieldSubLog(group.id, { latDec: e.target.value })} /><select className={`${tw.input} w-auto`} value={group.latDecDir} onChange={(e) => updateFieldSubLog(group.id, { latDecDir: e.target.value })}><option value="N">N</option><option value="S">S</option></select></div></div>
                        <div className="space-y-1"><label className="text-[8px] font-black uppercase tracking-widest text-slate-500">Longitude</label><div className="flex gap-1"><input type="number" step="any" className={tw.input} value={group.lonDec} onChange={(e) => updateFieldSubLog(group.id, { lonDec: e.target.value })} /><select className={`${tw.input} w-auto`} value={group.lonDecDir} onChange={(e) => updateFieldSubLog(group.id, { lonDecDir: e.target.value })}><option value="W">W</option><option value="E">E</option></select></div></div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2"><input type="date" className={tw.input} value={group.date} onChange={(e) => updateFieldSubLog(group.id, { date: e.target.value })} /><input type="time" className={tw.input} value={group.startTime} onChange={(e) => updateFieldSubLog(group.id, { startTime: e.target.value })} /><input type="time" className={tw.input} value={group.endTime} onChange={(e) => updateFieldSubLog(group.id, { endTime: e.target.value })} /></div>
                      <div className="grid grid-cols-1 sm:grid-cols-4 gap-2"><div className="space-y-1"><label className="text-[8px] font-black uppercase tracking-widest text-slate-500">Wind (mph)</label><input type="number" className={tw.input} value={group.windSpeed} onChange={(e) => updateFieldSubLog(group.id, { windSpeed: e.target.value })} /></div><div className="space-y-1"><label className="text-[8px] font-black uppercase tracking-widest text-slate-500">Direction</label><select className={tw.input} value={group.windDirection} onChange={(e) => updateFieldSubLog(group.id, { windDirection: e.target.value })}><option>N</option><option>NE</option><option>E</option><option>SE</option><option>S</option><option>SW</option><option>W</option><option>NW</option></select></div><div className="space-y-1"><label className="text-[8px] font-black uppercase tracking-widest text-slate-500">Temperature (F)</label><input type="number" className={tw.input} value={group.temp} onChange={(e) => updateFieldSubLog(group.id, { temp: e.target.value })} /></div><div className="space-y-1"><label className="text-[8px] font-black uppercase tracking-widest text-slate-500">Humidity (%)</label><input type="number" className={tw.input} value={group.humidity} onChange={(e) => updateFieldSubLog(group.id, { humidity: e.target.value })} /></div></div>
                      <div className="space-y-1"><label className="text-[8px] font-black uppercase tracking-widest text-slate-500">On-site Gust (mph, optional){group.windGust !== undefined && group.windGust !== '' ? ` · forecast peak ${group.windGust}` : ''}</label><input type="number" className={tw.input} value={group.windGustOnSite || ''} onChange={(e) => updateFieldSubLog(group.id, { windGustOnSite: e.target.value })} /></div>
                      {group.wxKey && <p className="text-[9px] text-slate-500 font-bold">Weather summary: {wxSummary(group)}</p>}
                      <div className="flex justify-end"><button type="button" onClick={() => fillSubLogWeather(group)} className="flex items-center gap-2 px-3 py-2 rounded-xl bg-blue-500/10 border border-blue-500/30 text-blue-400 text-[9px] font-black uppercase tracking-widest"><Cloud size={12} /> Auto-Fill Weather</button></div>
                    </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="space-y-6">
          <h3 className="text-blue-400 font-black uppercase text-[10px] tracking-widest border-b border-slate-800 pb-2">Application Parameters</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="flex flex-col gap-2 min-w-0">
              <label className={tw.label}>Target (Crop/Vegetation)</label>
              <select className={tw.input} value={state.whatWasTreated} onChange={e => {
                const crop = e.target.value;
                if (crop && crop !== 'ADD_NEW') {
                  try {
                    const saved = localStorage.getItem(`sprayops_crop_${crop.toLowerCase().replace(/\s+/g, '_')}`);
                    if (saved) {
                      const s = JSON.parse(saved);
                      setState({ ...state, whatWasTreated: crop, targetPest: s.targetPest ?? state.targetPest, nozzleDesc: s.nozzleDesc ?? state.nozzleDesc, targetDistance: s.targetDistance ?? state.targetDistance, pumpPressure: s.pumpPressure ?? state.pumpPressure, swathWidth: s.swathWidth ?? state.swathWidth, travelSpeed: s.travelSpeed ?? state.travelSpeed, speedUnit: s.speedUnit ?? state.speedUnit, driftPractices: s.driftPractices ?? state.driftPractices });
                      return;
                    }
                  } catch (_) {}
                }
                setState({ ...state, whatWasTreated: crop });
              }}>
                <option className="bg-slate-900" value="">Select Crop...</option>
                <option className="bg-slate-900" value="Corn">Corn</option>
                <option className="bg-slate-900" value="Soybeans">Soybeans</option>
                {crops.filter(c => c.name !== 'Corn' && c.name !== 'Soybeans').map(c => (
                  <option key={c.id} className="bg-slate-900" value={c.name}>{String(c.name)}</option>
                ))}
                {customCrops.filter(name => !['Corn','Soybeans'].includes(name) && !crops.find(c => c.name === name)).map(name => (
                  <option key={name} className="bg-slate-900" value={name}>{name}</option>
                ))}
                <option className="bg-slate-800 text-[#9cd33b]" value="ADD_NEW">+ Add Crop/Vegetation</option>
              </select>
              {state.whatWasTreated === 'ADD_NEW' && (
                <input placeholder="New Crop Name" className={tw.input} value={state.customCrop || ''} onChange={e => setState({ ...state, customCrop: e.target.value })} required />
              )}
            </div>
            <div className="space-y-2">
              <label className={tw.label}>Target Pest</label>
              <input className={tw.input} value={state.targetPest} onChange={e => setState({ ...state, targetPest: e.target.value })} />
              <div className="flex gap-2">
                <select className={tw.input} defaultValue="" onChange={(e) => { applySprayTemplate(e.target.value); e.target.value = ''; }}>
                  <option value="">Apply spray settings template...</option>
                  {sprayTemplates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
                </select>
                <button type="button" onClick={saveSprayTemplate} className="shrink-0 px-3 rounded-xl border border-slate-700 text-[9px] font-black uppercase tracking-widest text-[#9cd33b] hover:bg-[#9cd33b]/10">Save Template</button>
              </div>
              {sprayTemplates.length > 0 && (
                <div className="space-y-1.5">
                  {sprayTemplates.map((template) => (
                    <div key={template.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800">
                      <span className="text-[9px] font-black uppercase tracking-widest text-slate-300 truncate">{template.name}</span>
                      <div className="flex items-center gap-3 shrink-0">
                        <button type="button" title="Rename" onClick={() => renameSprayTemplate(template.id)} className="text-[9px] font-black uppercase tracking-widest text-blue-400 hover:text-blue-300">Rename</button>
                        <button type="button" title="Overwrite with current settings" onClick={() => updateSprayTemplateFromCurrent(template.id)} className="text-[9px] font-black uppercase tracking-widest text-[#9cd33b] hover:text-[#bce455]">Update</button>
                        <button type="button" title="Delete" onClick={() => deleteSprayTemplate(template.id)} className="text-red-500 hover:text-red-400"><Trash2 size={13} /></button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-6">
            <div className="space-y-2">
              <label className={tw.label}>Nozzle Desc</label>
              <select className={tw.input} value={state.nozzleDesc} onChange={e => setState({ ...state, nozzleDesc: e.target.value })}>
              <option value="Atomizer Sprinklers">Atomizer Sprinklers</option>
              <option value="Flat Fan">Flat Fan</option>
              <option value="Hollow Cone">Hollow Cone</option>
              <option value="Solid Cone">Solid Cone</option>
              <option value="Other">Other...</option>
            </select>
            </div>
            <div className="space-y-2"><label className={tw.label}>Target Distance</label><div className="relative"><input type="number" step="any" className={tw.input} value={state.targetDistance} onChange={e => setState({ ...state, targetDistance: e.target.value })} /><span className="absolute right-4 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 font-black">FT</span></div></div>
            <div className="space-y-2"><label className={tw.label}>Swath Width</label><div className="relative"><input type="number" step="any" className={tw.input} value={state.swathWidth} onChange={e => setState({ ...state, swathWidth: e.target.value })} /><span className="absolute right-4 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 font-black">FT</span></div></div>
            <div className="space-y-2"><label className={tw.label}>GPM <span className="text-slate-600 normal-case font-normal">{state.swathWidth && state.travelSpeed && state.appRate ? '· auto' : ''}</span></label><div className="relative"><input type="number" step="any" className={tw.input} value={state.pumpPressure} onChange={e => setState({ ...state, pumpPressure: e.target.value })} /><span className="absolute right-4 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 font-black">GPM</span></div></div>

            <div className="space-y-2 min-w-0">
              <label className={tw.label}>Speed</label>
              <div className="flex gap-2">
                <input type="number" step="any" className={tw.input} value={state.travelSpeed} onChange={e => setState({ ...state, travelSpeed: e.target.value })} />
                <select className={`${tw.input} w-auto`} value={state.speedUnit} onChange={e => setState({ ...state, speedUnit: e.target.value })}>
                  <option>ft/sec</option>
                  <option>mph</option>
                </select>
              </div>
            </div>
          </div>
          <div className="space-y-2"><label className={tw.label}>Drift Management Strategy</label><textarea rows={4} className={`${tw.input} resize-vertical`} value={state.driftPractices} onChange={e => setState({ ...state, driftPractices: e.target.value })} /></div>
        </div>
        <div className="space-y-6">
          <div className="flex justify-between items-center border-b border-slate-800 pb-2">
            <h3 className="text-[#9cd33b] font-black uppercase text-[10px] tracking-widest">Product & Application</h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="flex flex-col gap-2 min-w-0">
              <label className={tw.label}>Chemical Products</label>
              <select
                className={tw.input}
                value=""
                onChange={e => {
                  if (e.target.value === 'ADD_NEW') {
                    setInlineProduct(true);
                  } else if (e.target.value) {
                    const chemicals = Array.isArray(state.chemicals) ? state.chemicals : (state.chemical ? [state.chemical] : []);
                    const nextChemicals = chemicals.includes(e.target.value) ? chemicals : [...chemicals, e.target.value];
                    setState({ ...state, chemicals: nextChemicals, chemical: nextChemicals.join(', ') });
                  }
                }}
              >
                <option className="bg-slate-900" value="">Add product...</option>
                {products.map(p => <option className="bg-slate-900" key={p.id} value={p.name}>{String(p.name)}</option>)}
                <option className="bg-slate-800 text-[#9cd33b]" value="ADD_NEW">+ Create New Product</option>
              </select>
              <div className="flex flex-wrap gap-2">
                {(Array.isArray(state.chemicals) && state.chemicals.length > 0 ? state.chemicals : (state.chemical ? [state.chemical] : [])).map((chemical) => (
                  <button type="button" key={chemical} onClick={() => {
                    const chemicals = (Array.isArray(state.chemicals) ? state.chemicals : [state.chemical]).filter((item) => item !== chemical);
                    setState({ ...state, chemicals, chemical: chemicals.join(', ') });
                  }} className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#9cd33b]/10 border border-[#9cd33b]/30 text-[#9cd33b] text-[9px] font-black uppercase tracking-widest">
                    {chemical}<X size={11} />
                  </button>
                ))}
              </div>
              {inlineProduct && (
                <div className="p-6 bg-slate-950 border border-[#9cd33b]/50 rounded-2xl space-y-4 min-w-0 mt-2">
                  <div className="flex justify-between items-center border-b border-slate-800 pb-4 mb-2">
                    <span className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest truncate pr-2">New Product Profile</span>
                    <button onClick={() => setInlineProduct(false)} className={`${tw.btnBase} ${tw.btnSecondary} py-2 px-3 shrink-0`}><X size={14} /></button>
                  </div>
                  <div className="grid grid-cols-1 gap-4">
                    <div className="space-y-2"><label className={tw.label}>Chemical Name</label><input className={tw.input} value={newProdData.name} onChange={e => setNewProdData({ ...newProdData, name: e.target.value })} required /></div>
                    <div className="space-y-2"><label className={tw.label}>Default Rate</label><div className="relative"><input type="number" step="any" className={tw.input} value={newProdData.defaultRate} onChange={e => setNewProdData({ ...newProdData, defaultRate: e.target.value })} required /><span className="absolute right-4 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 font-black">oz/ac</span></div></div>
                    <div className="space-y-2"><label className={tw.label}>Current Inventory</label><div className="relative"><input type="number" step="any" className={tw.input} value={newProdData.inventory} onChange={e => setNewProdData({ ...newProdData, inventory: e.target.value })} /><span className="absolute right-4 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 font-black">Gal</span></div></div>
                  </div>
                </div>
              )}
            </div>
            <div className="space-y-2"><label className={tw.label}>Application Volume</label><div className="relative"><input type="number" step="any" className={tw.input} value={state.appRate} onChange={e => setState({ ...state, appRate: e.target.value })} /><span className="absolute right-4 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 font-black">GPA</span></div></div>
          </div>
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <button type="button" onClick={() => setShowChecklist(p => !p)} className="flex items-center gap-2 text-[#9cd33b] font-black uppercase text-[10px] tracking-widest hover:text-white transition-colors">
              <ClipboardCheck size={14} /> Pre-Flight Checklist
              <span className="text-slate-500 ml-1">{showChecklist ? '▲' : '▼'} {(state.checklist && state.checklist.length > 0 ? state.checklist : DEFAULT_PFC_ITEMS).filter(c => c.done).length}/{(state.checklist && state.checklist.length > 0 ? state.checklist : DEFAULT_PFC_ITEMS).length}</span>
            </button>
            {showChecklist && (() => {
              const list = state.checklist && state.checklist.length > 0 ? state.checklist : DEFAULT_PFC_ITEMS;
              const allDone = list.every(c => c.done);
              return (
                <button type="button" onClick={() => setState({ ...state, checklist: list.map(c => ({ ...c, done: !allDone })) })}
                  className="text-[9px] font-black uppercase tracking-widest px-3 py-1.5 rounded-xl border transition-colors bg-[#9cd33b]/10 border-[#9cd33b]/30 text-[#9cd33b] hover:bg-[#9cd33b]/20">
                  {allDone ? 'Uncheck All' : 'Check All'}
                </button>
              );
            })()}
          </div>
          {showChecklist && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {(state.checklist && state.checklist.length > 0 ? state.checklist : DEFAULT_PFC_ITEMS).map((item, i) => (
                <label key={i} className={`flex items-center gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                  item.done ? 'bg-[#9cd33b]/10 border-[#9cd33b]/30 text-[#9cd33b]' : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                }`}>
                  <input type="checkbox" className="accent-[#9cd33b]" checked={item.done} onChange={() => {
                    const list = (state.checklist && state.checklist.length > 0 ? state.checklist : DEFAULT_PFC_ITEMS).map(c => ({ ...c }));
                    list[i] = { ...list[i], done: !list[i].done };
                    setState({ ...state, checklist: list });
                  }} />
                  <span className="text-[10px] font-black uppercase tracking-widest">{item.label}</span>
                </label>
              ))}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-4">
              <div className="space-y-2">
                <label className={tw.label}>Attached NOTAM</label>
                <select className={tw.input} value={state.attachedNotam || ''} onChange={e => setState({ ...state, attachedNotam: e.target.value })}>
                  <option className="bg-slate-900" value="">None</option>
                  {(notams || []).map(n => <option className="bg-slate-900" key={n.id} value={n.notamNumber}>{String(n.notamNumber)} ({String(n.date)})</option>)}
                </select>
              </div>
              <div className="border-t border-slate-800 pt-4 mt-4 space-y-4">
                <h3 className="text-[#9cd33b] font-black uppercase text-[10px] tracking-widest">COA Monthly Reporting</h3>
                <div className="space-y-2">
                  <label className={tw.label}>Takeoff or Landing Damage</label>
                  <select className={tw.input} value={state.takeoffLandingDamage || 'None'} onChange={(e) => setState({ ...state, takeoffLandingDamage: e.target.value })}>
                    <option value="None">None</option><option value="Reported">Reported</option>
                  </select>
                </div>
                {state.takeoffLandingDamage === 'Reported' && <div className="space-y-2"><label className={tw.label}>Damage Details</label><textarea rows={3} className={`${tw.input} resize-vertical`} value={state.takeoffLandingDamageDetails || ''} onChange={(e) => setState({ ...state, takeoffLandingDamageDetails: e.target.value })} required /></div>}
                <div className="space-y-2">
                  <label className={tw.label}>Equipment Malfunction</label>
                  <select className={tw.input} value={state.equipmentMalfunction || 'None'} onChange={(e) => setState({ ...state, equipmentMalfunction: e.target.value, equipmentMalfunctionCategories: e.target.value === 'Reported' ? state.equipmentMalfunctionCategories || [] : [] })}>
                    <option value="None">None</option><option value="Reported">Reported</option>
                  </select>
                </div>
                {state.equipmentMalfunction === 'Reported' && <>
                  <div className="space-y-2"><label className={tw.label}>Malfunction Categories</label><div className="grid grid-cols-1 sm:grid-cols-2 gap-2">{['Control station', 'Electrical system', 'Fuel system', 'Navigation system', 'On-board flight control', 'Powerplant', 'In-flight fire', 'Other'].map((category) => <label key={category} className="flex items-center gap-2 text-[10px] text-slate-300"><input type="checkbox" className="accent-[#9cd33b]" checked={(state.equipmentMalfunctionCategories || []).includes(category)} onChange={() => { const categories = state.equipmentMalfunctionCategories || []; setState({ ...state, equipmentMalfunctionCategories: categories.includes(category) ? categories.filter((item) => item !== category) : [...categories, category] }); }} />{category}</label>)}</div></div>
                  <div className="space-y-2"><label className={tw.label}>Malfunction Details</label><textarea rows={3} className={`${tw.input} resize-vertical`} value={state.equipmentMalfunctionDetails || ''} onChange={(e) => setState({ ...state, equipmentMalfunctionDetails: e.target.value })} required /></div>
                </>}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3"><div className="space-y-2"><label className={tw.label}>Lost-Link Events</label><input type="number" min="0" className={tw.input} value={state.lostLinkEventCount ?? '0'} onChange={(e) => setState({ ...state, lostLinkEventCount: e.target.value })} required /></div><div className="space-y-2"><label className={tw.label}>Total Lost-Link Duration</label><div className="relative"><input type="number" min="0" step="any" className={tw.input} value={state.lostLinkDurationMinutes ?? '0'} onChange={(e) => setState({ ...state, lostLinkDurationMinutes: e.target.value })} required /><span className="absolute right-4 top-1/2 -translate-y-1/2 text-[9px] text-slate-500 font-black">MIN</span></div></div></div>
                {Number(state.lostLinkEventCount) > 0 && <div className="space-y-2"><label className={tw.label}>Lost-Link Details</label><textarea rows={3} className={`${tw.input} resize-vertical`} value={state.lostLinkDetails || ''} onChange={(e) => setState({ ...state, lostLinkDetails: e.target.value })} required /></div>}
              </div>
            </div>
            <div className="space-y-2 min-w-0"><label className={tw.label}>Field Boundary Configuration</label>
              <div
                className={`flex flex-col sm:flex-row gap-3 mt-2 p-4 rounded-[2rem] border-2 border-dashed transition-all duration-300 ${isDragging ? 'border-[#9cd33b] bg-[#9cd33b]/10 scale-[1.02]' : 'border-transparent bg-slate-900/30'}`}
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
                <a href="https://earth.google.com/web/" target="_blank" rel="noopener noreferrer" className="flex-1 px-4 py-4 rounded-2xl bg-blue-500/10 text-blue-400 border border-blue-500/30 text-[10px] font-black uppercase tracking-widest flex justify-center items-center gap-2 hover:bg-blue-500/20 transition-colors no-underline"><Globe size={16} />Open Google Earth</a>
                <button type="button" onClick={() => setShowFieldMapper(true)} className="flex-1 px-4 py-4 rounded-2xl bg-[#9cd33b]/10 text-[#9cd33b] border border-[#9cd33b]/30 text-[10px] font-black uppercase tracking-widest flex justify-center items-center gap-2 hover:bg-[#9cd33b]/20 transition-colors"><Map size={16} />Draw on Map</button>
                <button type="button" onClick={() => kmlRef.current?.click()} className={`flex-1 px-4 py-4 rounded-2xl text-[10px] font-black uppercase tracking-widest border flex justify-center items-center gap-2 transition-colors ${state.kmlFileName ? 'bg-[#9cd33b]/10 border-[#9cd33b]/50 text-[#9cd33b]' : 'bg-slate-900 border-slate-800 text-slate-200'}`}>{state.kmlFileName || 'Attach KML'}</button>
                {state.kmlFileName && <button type="button" onClick={() => { setState({ ...state, kmlData: null, kmlFileName: '' }); if (kmlRef.current) kmlRef.current.value = ""; }} className={`${tw.btnBase} ${tw.btnDanger} shrink-0 self-center`}><X size={16} /></button>}
                <input type="file" accept=".kml" ref={kmlRef} className="hidden" onChange={handleKml} />
              </div>
              {isSavedLog
                ? <AsAppliedPhoto logId={state.id} tenantId={currentTenantId} notify={notify} />
                : <p className="text-[9px] text-slate-500 uppercase tracking-widest pt-2">Save this log, then edit it to attach an as-applied map photo.</p>}
            </div>
            <FieldMapper
              open={showFieldMapper}
              onClose={() => setShowFieldMapper(false)}
              initialLat={state.latDec || 38.5}
              initialLon={state.lonDec ? `-${state.lonDec}` : -90.2}
              initialKml={state.kmlData}
              onApply={(data) => {
                const fieldId = `drawn-field-${Date.now()}`;
                const field = {
                  id: fieldId,
                  name: state.locationName || 'Drawn Field',
                  acres: String(data.acres),
                  kmlData: data.kmlData,
                  kmlFileName: data.kmlFileName,
                  finalLat: data.finalLat,
                  finalLon: data.finalLon,
                  latDec: data.finalLat,
                  lonDec: data.finalLon,
                  latDecDir: 'N',
                  lonDecDir: 'W',
                };
                setState((prev) => ({
                  ...prev,
                  kmlData: data.kmlData,
                  kmlFileName: data.kmlFileName,
                  latDec: data.finalLat,
                  lonDec: data.finalLon,
                  finalLat: data.finalLat,
                  finalLon: data.finalLon,
                  totalAcreage: String(data.acres),
                  sourceFields: [...(prev.sourceFields || []).filter((item) => !item.id?.startsWith('drawn-field-')), field],
                  sourceFieldIds: [fieldId],
                  activeSourceFieldId: fieldId,
                  isFieldLog: true,
                }));
                setSelectedSourceFieldIds([fieldId]);
                if (notify) notify(`Field boundary applied — ${data.acres} acres`, 'success');
              }}
            />
          </div>
        </div>
        </div>
      </FormCard>
    );
  }
  const handleExportFlightLogPdf = async () => {
    if (logs.length === 0) { notify('No flight logs to export.', 'error'); return; }
    try {
      const html2pdfModule = await import('html2pdf.js');
      const html2pdf = html2pdfModule.default || html2pdfModule;
      const rows = logs.map((l) =>
        `<tr><td style="padding:6px;border:1px solid #ddd">${l.date || ''}</td><td style="padding:6px;border:1px solid #ddd">${l.customer || ''}</td><td style="padding:6px;border:1px solid #ddd">${(l.selectedAircraft || []).join(', ')}</td><td style="padding:6px;border:1px solid #ddd">${l.chemical || ''}</td><td style="padding:6px;border:1px solid #ddd">${l.locationName || ''}</td><td style="padding:6px;border:1px solid #ddd">${l.treatedAcreage || l.totalAcreage || ''} ac</td></tr>`
      ).join('');
      const html = `<div style="font-family:sans-serif;padding:20px"><h1 style="font-size:20px;margin-bottom:4px">Flight Record Ledger</h1><p style="color:#666;margin-bottom:16px">Exported ${new Date().toLocaleDateString()}</p><table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr style="background:#222;color:#fff"><th style="padding:8px;border:1px solid #444;text-align:left">Date</th><th style="padding:8px;border:1px solid #444;text-align:left">Client</th><th style="padding:8px;border:1px solid #444;text-align:left">Aircraft</th><th style="padding:8px;border:1px solid #444;text-align:left">Chemical</th><th style="padding:8px;border:1px solid #444;text-align:left">Location</th><th style="padding:8px;border:1px solid #444;text-align:left">Acres</th></tr></thead><tbody>${rows}</tbody></table><p style="color:#999;margin-top:16px;font-size:10px">${logs.length} total flight records</p></div>`;
      const wrapper = document.createElement('div');
      wrapper.innerHTML = html;
      document.body.appendChild(wrapper);
      await html2pdf().set({ margin: 0.5, filename: `Flight_Logs_${new Date().toISOString().slice(0, 10)}.pdf`, image: { type: 'jpeg', quality: 0.98 }, html2canvas: { scale: 2 }, jsPDF: { unit: 'in', format: 'letter', orientation: 'landscape' } }).from(wrapper).save();
      document.body.removeChild(wrapper);
      notify('Flight log PDF exported.', 'success');
    } catch { notify('PDF export failed. Try again.', 'error'); }
  };

  const handleExportFlightLogCsv = () => {
    if (logs.length === 0) { notify('No flight logs to export.', 'error'); return; }
    const esc = (v) => { const s = String(v ?? ''); return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s; };
    const headers = ['Date','Start','End','PIC','Customer','Aircraft','Chemical','Rate (oz/ac)','Location','Total Acres','Treated Acres','Flight Time (min)','Coordinates','Wind','Temp','Humidity'];
    const rows = logs.map((l) => [
      l.date, l.startTime, l.endTime, l.pic || '', l.customer, (l.selectedAircraft || []).join('; '),
      l.chemical, l.applicationRate, l.locationName, l.totalAcreage, l.treatedAcreage,
      l.flightTimeMinutes || '', `${l.latitude || ''},${l.longitude || ''}`,
      l.windSpeed ? `${l.windSpeed} ${l.windDirection || ''}` : '', l.temperature, l.humidity
    ].map(esc).join(','));
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Flight_Logs_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notify('Flight log CSV exported.', 'success');
  };

  return (
    <>
      <TableCard title="Flight Record Ledger" icon={FileText} actionLabel="Log Mission" onAction={() => setState({ ...(defaultState || {}), isEditing: true, id: `log-${Date.now()}` })}>
      {showBulkPanel && (
        <div className="p-4 space-y-4 border-b border-slate-800 bg-slate-950/40">
          <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest">
            Select pending work orders to queue their complete mission records. Each selection opens the normal full-detail form with its work order information pre-filled; after saving, the next selected order opens automatically.
          </p>
          <div className="space-y-3">
            {workOrders.length === 0 ? (
              <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest text-center py-4">No pending work orders available.</p>
            ) : workOrders.map((workOrder) => (
              <label key={workOrder.id} className="flex items-center gap-3 bg-slate-900 border border-slate-800 rounded-xl p-3 cursor-pointer">
                <input type="checkbox" checked={bulkSelectedIds.includes(workOrder.id)} onChange={() => toggleBulkSelection(workOrder.id)} className="shrink-0 accent-[#9cd33b]" />
                <div className="min-w-0">
                  <p className="text-xs font-black text-slate-200 truncate">{workOrder.title || workOrder.customer || 'Untitled Work Order'}</p>
                  <p className="text-[9px] text-slate-500 font-bold uppercase tracking-widest truncate">{workOrder.customer} • {workOrder.date || 'no date'} • {workOrder.acres || 0} AC</p>
                </div>
              </label>
            ))}
          </div>
          <div className="flex justify-end">
            <Button type="button" onClick={startBulkQueue} className="text-[10px] !px-4 !py-2" disabled={bulkSelectedIds.length === 0}>
              <Plane size={13} /> Start Complete Logs ({bulkSelectedIds.length})
            </Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap justify-between gap-3 p-4">
        <div className="relative min-w-0 flex-1 max-w-xs">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            placeholder="Search logs..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-slate-950 border border-slate-800 pl-9 pr-4 py-2.5 rounded-xl text-xs text-slate-200 outline-none focus:border-[#9cd33b] transition-colors"
          />
        </div>
        <div className="flex flex-wrap gap-2">
        {selectedIds.size > 0 && (
          <Button variant="secondary" onClick={handleBulkDelete} className="text-[10px] text-red-400 border-red-500/30 hover:bg-red-500/10 !px-3 !py-2.5">
            <Trash2 size={14} /> Delete ({selectedIds.size})
          </Button>
        )}
        <Button variant="secondary" onClick={handleExportFlightLogCsv} className="text-[10px] !px-3 !py-2.5"><Download size={14} /> CSV</Button>
        <Button variant="secondary" onClick={handleExportFlightLogPdf} className="text-[10px] !px-3 !py-2.5"><Download size={14} /> PDF</Button>        </div>      </div>
      <table className="w-full text-left min-w-[700px]">
        <thead className={tw.thead}>
          <tr>
            <th className={tw.th + " w-10"}>
              <input type="checkbox" className="accent-[#9cd33b]" checked={sortedLogs.length > 0 && selectedIds.size === sortedLogs.length} onChange={() => toggleAll(sortedLogs.map(l => l.id))} />
            </th>
            <th className={tw.th + " cursor-pointer select-none hover:text-slate-200 transition-colors"} onClick={() => toggleSort('date')}>Date / Times<SortIcon field="date" /></th>
            <th className={tw.th + " cursor-pointer select-none hover:text-slate-200 transition-colors"} onClick={() => toggleSort('customer')}>Fleet / Client<SortIcon field="customer" /></th>
            <th className={tw.th}>PIC</th>
            <th className={tw.th + " cursor-pointer select-none hover:text-slate-200 transition-colors"} onClick={() => toggleSort('chemical')}>Product / Location<SortIcon field="chemical" /></th>
            <th className={tw.th + " text-right"}>Verified / Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/40">
          {sortedLogs.length === 0 && <tr><td colSpan="6" className="p-8 text-center text-slate-500 font-bold uppercase tracking-widest">No flights logged.</td></tr>}
          {sortedLogs.map(log => (
            <tr key={log.id} className={tw.tr}>
              <td className={tw.td + " w-10"}>
                <input type="checkbox" className="accent-[#9cd33b]" checked={selectedIds.has(log.id)} onChange={() => toggleSelect(log.id)} />
              </td>
              <td className={tw.td + " min-w-[150px]"}>
                <p className="font-black text-slate-100 text-xs break-words">{String(log.date)}</p>
                <p className="text-[10px] text-slate-400 font-mono mt-1 uppercase break-words">{String(log.startTime)} - {String(log.endTime)}</p>
                {log.attachedNotam && <span className="inline-block mt-2 text-[8px] bg-blue-500/10 text-blue-400 border border-blue-500/20 px-2 py-0.5 rounded-full font-black uppercase">NOTAM: {log.attachedNotam}</span>}
              </td>
              <td className={tw.td + " min-w-[150px] relative"}>
                <div className="flex flex-wrap items-center gap-1 mb-2">
                  {log.selectedAircraft?.map((acID, i) => {
                    const isCurrentAircraft = fleet.some((aircraft) => aircraftRegistrationKey(aircraft.id) === aircraftRegistrationKey(acID));
                    return <span key={i} className={`text-[9px] font-black px-2 py-0.5 rounded-full border break-words ${isCurrentAircraft ? 'text-[#9cd33b] bg-slate-950 border-slate-800' : 'text-amber-400 bg-amber-500/10 border-amber-500/30'}`} title={isCurrentAircraft ? 'Current fleet aircraft' : 'This aircraft is no longer in the fleet'}>{String(acID)}{isCurrentAircraft ? '' : ' (removed)'}</span>;
                  })}
                  {onAssignAircraft && (
                    <button
                      type="button"
                      title="Assign Aircraft"
                      onClick={() => setAircraftPickerLogId(aircraftPickerLogId === log.id ? null : log.id)}
                      className="text-[9px] font-black uppercase tracking-widest text-slate-500 border border-dashed border-slate-700 rounded-full px-2 py-0.5 hover:text-[#9cd33b] hover:border-[#9cd33b]/50 transition-colors"
                    >
                      {log.selectedAircraft?.length ? 'Edit' : '+ Assign'}
                    </button>
                  )}
                </div>
                {aircraftPickerLogId === log.id && (
                  <div className="absolute z-20 top-full left-0 mt-1 w-64 bg-slate-900 border border-slate-800 rounded-xl shadow-xl p-3 space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                      {fleet.map((d, i) => {
                        const droneId = d.id || `Unknown-${i}`;
                        const isSelected = (log.selectedAircraft || []).some((aircraftId) => aircraftRegistrationKey(aircraftId) === aircraftRegistrationKey(droneId));
                        return (
                          <button
                            key={i}
                            type="button"
                            onClick={() => {
                              const cur = log.selectedAircraft || [];
                              const newSelection = cur.includes(droneId) ? cur.filter((a) => a !== droneId) : [...cur, droneId];
                              onAssignAircraft(log.id, newSelection);
                            }}
                            className={`px-2.5 py-1.5 rounded-lg border text-[9px] font-black uppercase tracking-widest transition-all truncate max-w-full ${
                              isSelected
                                ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]'
                                : 'bg-slate-950 border-slate-800 text-slate-500 hover:border-[#9cd33b]/50'
                            }`}
                          >
                            {String(droneId)}
                          </button>
                        );
                      })}
                      {fleet.length === 0 && <p className="text-[9px] text-slate-500 font-bold uppercase tracking-widest">No aircraft in fleet.</p>}
                    </div>
                    <button type="button" onClick={() => setAircraftPickerLogId(null)} className="text-[9px] font-black uppercase tracking-widest text-slate-500 hover:text-slate-200">Done</button>
                  </div>
                )}
                <p className="text-[10px] text-slate-300 font-black uppercase tracking-tight break-words">{String(log.customer)}</p>
              </td>
              <td className={tw.td + " min-w-[100px] relative"}>
                <button
                  type="button"
                  title="Assign PIC"
                  onClick={() => setPicPickerLogId(picPickerLogId === log.id ? null : log.id)}
                  className="text-[9px] font-black uppercase tracking-widest text-slate-400 border border-dashed border-slate-700 rounded-full px-2 py-1 hover:text-[#9cd33b] hover:border-[#9cd33b]/50 transition-colors"
                >
                  {log.picName || '+ Assign'}
                </button>
                {picPickerLogId === log.id && (
                  <div className="absolute z-20 top-full left-0 mt-1 w-36 bg-slate-900 border border-slate-800 rounded-xl shadow-xl p-2 space-y-1">
                    {['', 'Reid', 'Evan'].map((pic) => (
                      <button key={pic || 'unassigned'} type="button" onClick={() => { onAssignPic(log.id, pic); setPicPickerLogId(null); }} className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest transition-colors ${log.picName === pic ? 'bg-[#9cd33b] text-[#020617]' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'}`}>
                        {pic || 'Unassigned'}
                      </button>
                    ))}
                  </div>
                )}
              </td>
              <td className={tw.td + " min-w-[150px]"}>
                <p className="font-black text-[#9cd33b] uppercase text-xs break-words">{String(log.chemical)}</p>
                <p className="text-[10px] text-slate-400 uppercase font-bold break-words">{String(log.locationName)} | {String(log.treatedAcreage)} AC</p>
                <p className="text-[10px] text-slate-500 font-bold break-words mt-1">{wxSummary(log) || 'Weather not recorded'}</p>
              </td>
              <td className={tw.td + " text-right flex justify-end gap-3 items-center whitespace-nowrap"}>
                {log.picName && <div className="inline-flex items-center gap-2 text-[9px] font-black text-[#9cd33b] border border-[#9cd33b]/30 bg-[#9cd33b]/10 px-3 py-1 rounded-full uppercase tracking-widest"><ShieldCheck size={12} /> Verified</div>}
                <button
                  type="button"
                  title="View map"
                  onClick={() => setMapPreviewLog(log)}
                  disabled={!log.kmlData && !log.finalLat && !log.latDec}
                  className="text-blue-400 hover:text-blue-300 disabled:text-slate-700 disabled:cursor-not-allowed"
                >
                  <Eye size={16} />
                </button>
                {/* Editing an already-saved log must never carry forward its original creation-time
                    work-order-revert map, or cancelling this edit would wrongly revert a work order
                    that was legitimately completed since this log was first saved. */}
                <button onClick={() => {
                  const ownIds = Array.isArray(log.sourceFieldIds) ? log.sourceFieldIds : [];
                  const storedFields = Array.isArray(log.sourceFields) ? log.sourceFields : [];
                  const sourceFields = storedFields.length > 0 ? storedFields : (log.kmlData || log.finalLat || log.latDec) ? [{
                    id: ownIds[0] || `${log.id}-field-1`,
                    name: log.locationName || 'Field',
                    acres: log.treatedAcreage || log.totalAcreage || '',
                    kmlData: log.kmlData,
                    kmlFileName: log.kmlFileName || log.locationName || 'Field boundary',
                    finalLat: log.finalLat ?? log.latDec ?? '',
                    finalLon: log.finalLon ?? log.lonDec ?? '',
                    latDec: log.latDec ?? '',
                    lonDec: log.lonDec ?? '',
                    latDecDir: log.latDecDir || (Number(log.finalLat) < 0 ? 'S' : 'N'),
                    lonDecDir: log.lonDecDir || (Number(log.finalLon) > 0 ? 'E' : 'W'),
                  }] : [];
                  const matchingFields = log.isFieldLog && ownIds.length > 0 ? sourceFields.filter((f) => ownIds.includes(f.id)) : sourceFields;
                  const ownFields = matchingFields.length > 0 ? matchingFields : sourceFields;
                  const fieldIds = ownIds.length > 0 ? ownIds : ownFields.map((field) => field.id).filter(Boolean);
                  const savedGroups = Array.isArray(log.fieldLogGroups) ? log.fieldLogGroups : [];
                  const lat = Number(log.finalLat);
                  const lon = Number(log.finalLon);
                  const latDec = Math.abs(parseFloat(log.latDec || log.finalLat) || 0).toFixed(6);
                  const lonDec = Math.abs(parseFloat(log.lonDec || log.finalLon) || 0).toFixed(6);
                  const fieldLogGroups = savedGroups.length > 0 ? savedGroups : (log.isFieldLog || ownFields.length > 0) && fieldIds.length > 0 ? [{
                    id: `edit-${log.id}`,
                    fieldIds,
                    fieldName: log.locationName || 'Field',
                    acres: String(log.treatedAcreage || log.totalAcreage || 0),
                    kmlData: log.kmlData || ownFields.map((field) => field.kmlData).filter(Boolean).join('\n'),
                    latDec,
                    lonDec,
                    latDecDir: log.latDecDir || (Number.isFinite(lat) && lat < 0 ? 'S' : 'N'),
                    lonDecDir: log.lonDecDir || (Number.isFinite(lon) && lon > 0 ? 'E' : 'W'),
                    date: log.date || '',
                    startTime: log.startTime || '',
                    endTime: log.endTime || '',
                    windSpeed: log.windSpeed ?? '',
                    windDirection: log.windDirection || 'N',
                    temp: log.temp ?? '',
                    tempUnit: log.tempUnit || 'F',
                    humidity: log.humidity ?? '',
                    windMax: log.windMax ?? '',
                    windGust: log.windGust ?? '',
                    windGustOnSite: log.windGustOnSite ?? '',
                    windSpeedText: log.windSpeedText || '',
                    windDirectionText: log.windDirectionText || '',
                    tempText: log.tempText || '',
                    humidityText: log.humidityText || '',
                    wxSource: log.wxSource || '',
                    wxKey: log.wxKey || '',
                    selectedAircraft: log.selectedAircraft || [],
                  }] : [];
                  setState({ ...log, sourceFields: ownFields, sourceFieldIds: fieldIds, isFieldLog: !!(log.isFieldLog || fieldLogGroups.length > 0), fieldLogGroups, isEditing: true, originalWorkOrderStatuses: {} });
                }} className={tw.actionBtnEdit}><Edit3 size={16} /></button>
                <button onClick={() => { if (window.confirm('Are you sure you want to delete this flight log? This cannot be undone.')) onDelete('flight_logs', log.id); }} className={tw.actionBtnDel}><Trash2 size={16} /></button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </TableCard>
        {mapPreviewLog && typeof document !== 'undefined' && createPortal(
          <div className="fixed inset-0 z-[1000] bg-black/80 flex items-center justify-center p-4" onClick={() => setMapPreviewLog(null)}>
            <div className="relative z-[1001] bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-4xl p-4 space-y-4" onClick={(event) => event.stopPropagation()}>
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <h2 className="text-sm font-black uppercase tracking-widest text-slate-100 truncate">Flight Map</h2>
                  <p className="text-[10px] text-slate-500 uppercase tracking-widest mt-1 truncate">{mapPreviewLog.date} · {mapPreviewLog.locationName || mapPreviewLog.customer || 'Recorded operation'}</p>
                </div>
                <button type="button" onClick={() => setMapPreviewLog(null)} className="text-slate-400 hover:text-white" title="Close map"><X size={20} /></button>
              </div>
              <FlightLogMapPreview log={mapPreviewLog} />
            </div>
          </div>
        ,
        document.body
      )}
    </>
  );
};

const defaultLogState = {
  date: new Date().toLocaleDateString('en-CA'),
  startTime: '08:00',
  endTime: '10:00',
  selectedAircraft: [],
  picName: '',
  customer: '',
  locationName: '',
  totalAcreage: '',
  treatedAcreage: '',
  whatWasTreated: 'Corn',
  customCrop: '',
  targetPest: '',
  nozzleDesc: 'Atomizer Sprinklers',
  targetDistance: '',
  swathWidth: '',
  pumpPressure: '',
  travelSpeed: '',
  speedUnit: 'mph',
  driftPractices: '',
  coordType: 'Decimal',
  latDec: '',
  lonDec: '',
  latDecDir: 'N',
  lonDecDir: 'W',
  latDMS: { d: '', m: '', s: '', dir: 'N' },
  lonDMS: { d: '', m: '', s: '', dir: 'W' },
  coordinates: '',
  chemical: '',
  appRate: '',
  windSpeed: '',
  windDirection: 'N',
  temp: '',
  tempUnit: 'F',
  humidity: '',
  incidents: 'None',
  damageDescription: '',
  flightTimeValue: '',
  flightTimeUnit: 'Hours',
  flightTimeMinutes: '',
  kmlData: null,
  kmlFileName: '',
  attachedNotam: '',
  checklist: DEFAULT_PFC_ITEMS.map((item) => ({ ...item })),
};

export default MissionLogTab;
