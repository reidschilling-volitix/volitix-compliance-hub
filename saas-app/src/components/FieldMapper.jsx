import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, MapPin, Trash2, Layers, Search, MousePointerClick, Loader2, Eye, EyeOff, ChevronRight, ChevronDown, Upload, Undo2, Redo2, Pencil, Square, Crosshair, CheckCheck } from 'lucide-react';
import L from 'leaflet';
import 'leaflet-draw';
import 'leaflet-draw/dist/leaflet.draw.css';


import { polygonAreaSqM, haversineDist } from '../utils/geometry';

// Convert polygon points to KML string
const pointsToKml = (polygonPoints) => {
  if (!polygonPoints || polygonPoints.length < 3) return null;
  const coordStr = polygonPoints
    .map(([lat, lon]) => `${lon},${lat},0`)
    .join(' ');
  // Close the ring
  const first = polygonPoints[0];
  const closed = `${coordStr} ${first[1]},${first[0]},0`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Field Boundary</name>
    <Placemark>
      <name>Drawn Field</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${closed}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>
  </Document>
</kml>`;
};

// Distinct chemical color palette
const CHEM_COLORS = [
  '#f43f5e', '#3b82f6', '#f59e0b', '#10b981', '#a855f7',
  '#ec4899', '#06b6d4', '#ef4444', '#84cc16', '#6366f1',
  '#f97316', '#14b8a6', '#e879f9', '#22d3ee', '#facc15',
];
const getChemColor = (chemical, colorMap) => {
  if (!chemical) return '#64748b';
  if (colorMap[chemical]) return colorMap[chemical];
  const idx = Object.keys(colorMap).length % CHEM_COLORS.length;
  colorMap[chemical] = CHEM_COLORS[idx];
  return colorMap[chemical];
};

// Parse KML coordinates string into [[lat,lon],...]
const parseKmlCoords = (kml) => {
  if (!kml) return [];
  const all = [];
  const matches = [...kml.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
  matches.forEach((m) => {
    const pts = (m[1] || '').trim().split(/\s+/).map((pair) => {
      const [lonS, latS] = pair.split(',');
      const lat = parseFloat(latS);
      const lon = parseFloat(lonS);
      return (!isNaN(lat) && !isNaN(lon)) ? [lat, lon] : null;
    }).filter(Boolean);
    if (pts.length >= 3) all.push(pts);
  });
  return all;
};

const FieldMapper = ({ open, onClose, onApply, initialLat, initialLon, initialKml, referenceKml, workOrders = [], readOnly = false }) => {
  const mapRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const drawnItemsRef = useRef(null);
  // Selection & tool state (replaces old editing/snap state)
  const [activeTool, setActiveTool] = useState('select'); // 'select' | 'snap' | 'polygon' | 'rectangle'
  const [selectedLayerId, setSelectedLayerId] = useState(null);
  const [editingVertices, setEditingVertices] = useState(false);
  const activeToolRef = useRef('select');
  const selectedLayerRef = useRef(null);
  const editingVerticesRef = useRef(false);
  const polygonDrawRef = useRef(null);   // L.Draw.Polygon instance
  const rectangleDrawRef = useRef(null); // L.Draw.Rectangle instance
  const makeEditableRef = useRef(null);
  const hideMidpointMarkersRef = useRef(null);
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const undoRef = useRef(null);
  const redoRef = useRef(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [acreage, setAcreage] = useState(0);
  const [pointCount, setPointCount] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [snapping, setSnapping] = useState(false);
  const [showAllFields, setShowAllFields] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [expandedCustomers, setExpandedCustomers] = useState({});
  const overlayLayersRef = useRef([]);

  // Helper to assign a unique id to each polygon
  const polygonIdRef = useRef(1);

  const recalcAcreage = useCallback(() => {
    if (!drawnItemsRef.current) return;
    let totalArea = 0;
    let pts = 0;
    drawnItemsRef.current.eachLayer((layer) => {
      if (layer instanceof L.Polygon) {
        if (!layer._customId) {
          layer._customId = polygonIdRef.current++;
        }
        const latlngs = layer.getLatLngs()[0];
        const points = latlngs.map((ll) => [ll.lat, ll.lng]);
        totalArea += polygonAreaSqM(points);
        pts += points.length;
      }
    });
    setAcreage(totalArea / 4046.86);
    setPointCount(pts);
  }, []);

  // --- Cloud Function field boundary lookup ---
  // Calls getFieldBoundary which tries county parcel data first, then falls back to USDA CSB
  const FIELD_BOUNDARY_URL = 'https://us-central1-spray-drone-compliance-hub.cloudfunctions.net/getFieldBoundary';

  const handleSnapClick = useCallback(async (lat, lng) => {
    if (!drawnItemsRef.current || !mapInstanceRef.current) return;
    setSnapping(true);
    try {
      const resp = await fetch(`${FIELD_BOUNDARY_URL}?lat=${lat}&lng=${lng}`);
      const data = await resp.json();

      if (!data.found || !data.ring) {
        setSnapping(false);
        return false;
      }

      // ring is [[lon,lat],...] from ArcGIS — convert to Leaflet [lat,lon]
      const latlngs = data.ring.map(([lon, la]) => L.latLng(la, lon));
      const isParcel = data.source === 'county_parcel' || data.source === 'state_parcel' || data.source === 'discovered_parcel';
      const isAI = data.source === 'ai_sam';
      const polyColor = isAI ? '#a855f7' : isParcel ? '#3b82f6' : '#9cd33b';

      const poly = L.polygon(latlngs, {
        color: polyColor,
        weight: 3,
        fillColor: polyColor,
        fillOpacity: 0.2,
      });

      let tooltipHtml;
      if (isAI) {
        tooltipHtml = `<b>AI-Detected Field</b><br><span style="font-size:9px;opacity:0.5">Satellite imagery · Meta SAM · verify before use</span>`;
      } else if (isParcel) {
        const owner = data.attributes?.OWNER || data.attributes?.OWN_NAME || data.attributes?.OWNER1 || '';
        const parcelId = data.attributes?.PARCEL_ID || data.attributes?.PIN || data.attributes?.APN || data.attributes?.PARCELID || '';
        const ac = data.attributes?.ACRES || data.attributes?.GIS_ACRES || data.attributes?.CALCACRES || '';
        tooltipHtml = `<b>${data.countyName || 'Parcel'}</b>${owner ? ` · ${owner}` : ''}${ac ? ` · ${parseFloat(ac).toFixed(1)} ac` : ''}${parcelId ? `<br><span style="font-size:9px;opacity:0.7">${parcelId}</span>` : ''}<br><span style="font-size:9px;opacity:0.5">County parcel data · ${data.stateName || ''}</span>`;
      } else {
        const cropName = data.crop || 'Unknown';
        const ac = data.acres ? parseFloat(data.acres).toFixed(1) : '?';
        tooltipHtml = `<b>${cropName}</b> · ${ac} ac<br><span style="font-size:9px;opacity:0.7">USDA CSB ${data.year || '2022'} · ${data.csbid || ''}</span>`;
      }
      poly.bindTooltip(tooltipHtml, { sticky: true, className: 'csb-tooltip' });

      if (makeEditableRef.current) makeEditableRef.current(poly);
      drawnItemsRef.current.addLayer(poly);
      undoStackRef.current.push({ type: 'add', layer: poly });
      redoStackRef.current = [];
      setCanUndo(true);
      setCanRedo(false);
      recalcAcreage();
      setSnapping(false);
      return true;
    } catch { /* network error */ }
    setSnapping(false);
    return false;
  }, [recalcAcreage]);

  // File import (KML, GeoJSON, Shapefile-as-GeoJSON)
  const fileInputRef = useRef(null);

  const parseGeoJsonPolygons = (geojson) => {
    const rings = [];
    const feats = geojson.type === 'FeatureCollection' ? geojson.features
      : geojson.type === 'Feature' ? [geojson]
      : [{ type: 'Feature', geometry: geojson }];
    for (const f of feats) {
      const g = f?.geometry;
      if (!g) continue;
      if (g.type === 'Polygon') {
        rings.push(g.coordinates[0].map(([lon, lat]) => [lat, lon]));
      } else if (g.type === 'MultiPolygon') {
        for (const poly of g.coordinates) rings.push(poly[0].map(([lon, lat]) => [lat, lon]));
      }
    }
    return rings;
  };

  const handleFileImport = useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file || !drawnItemsRef.current || !mapInstanceRef.current) return;
    e.target.value = '';

    const reader = new FileReader();
    reader.onload = () => {
      const text = reader.result;
      let polygonSets = [];

      const ext = file.name.toLowerCase().split('.').pop();
      if (ext === 'kml' || ext === 'kmz') {
        // Parse KML
        polygonSets = parseKmlCoords(text);
      } else if (ext === 'geojson' || ext === 'json') {
        // Parse GeoJSON
        try {
          const geojson = JSON.parse(text);
          polygonSets = parseGeoJsonPolygons(geojson);
        } catch { /* invalid JSON */ }
      } else {
        // Try JSON (GeoJSON) first, then KML
        try {
          const geojson = JSON.parse(text);
          polygonSets = parseGeoJsonPolygons(geojson);
        } catch {
          polygonSets = parseKmlCoords(text);
        }
      }

      if (!polygonSets.length) {
        alert('No field boundaries found in file. Supported: KML, GeoJSON.');
        return;
      }

      let bounds = null;
      const importedLayers = [];
      for (const pts of polygonSets) {
        if (pts.length < 3) continue;
        const latlngs = pts.map(([lat, lon]) => L.latLng(lat, lon));
        const poly = L.polygon(latlngs, {
          color: '#a855f7',
          weight: 3,
          fillColor: '#a855f7',
          fillOpacity: 0.2,
        });
        const sqm = polygonAreaSqM(pts);
        const acres = (sqm / 4046.86).toFixed(1);
        poly.bindTooltip(`<b>Imported boundary</b> · ${acres} ac<br><span style="font-size:9px;opacity:0.7">${file.name}</span>`, { sticky: true, className: 'csb-tooltip' });
        if (makeEditableRef.current) makeEditableRef.current(poly);
        drawnItemsRef.current.addLayer(poly);
        importedLayers.push(poly);
        const b = poly.getBounds();
        bounds = bounds ? bounds.extend(b) : b;
      }

      if (importedLayers.length > 0) {
        undoStackRef.current.push({ type: 'addBatch', layers: importedLayers });
        redoStackRef.current = [];
        setCanUndo(true);
        setCanRedo(false);
      }
      if (bounds) mapInstanceRef.current.fitBounds(bounds, { padding: [60, 60] });
      recalcAcreage();
    };
    reader.readAsText(file);
  }, [recalcAcreage]);

  // Geocode search
  const handleSearch = useCallback(async () => {
    if (!searchQuery.trim() || !mapInstanceRef.current) return;
    setSearching(true);
    try {
      const resp = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(searchQuery)}&limit=1&countrycodes=us`, {
        headers: { 'Accept': 'application/json' },
      });
      const data = await resp.json();
      if (data.length > 0) {
        const { lat, lon } = data[0];
        mapInstanceRef.current.setView([parseFloat(lat), parseFloat(lon)], 16);
      }
    } catch { /* ignore */ }
    setSearching(false);
  }, [searchQuery]);

  useEffect(() => {
    if (!open || !mapRef.current) return;

    const timer = setTimeout(() => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
      undoStackRef.current = [];
      redoStackRef.current = [];
      setCanUndo(false);
      setCanRedo(false);
      // Reset tool to select when reopening
      setActiveTool('select');
      activeToolRef.current = 'select';
      selectedLayerRef.current = null;
      setSelectedLayerId(null);
      setEditingVertices(false);
      editingVerticesRef.current = false;

      const map = L.map(mapRef.current, {
        zoomControl: true,
        attributionControl: true,
      });

      const satellite = L.tileLayer(
        'https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, attribution: '&copy; Google' }
      );
      const hybrid = L.tileLayer(
        'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
        { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, attribution: '&copy; Google', pane: 'overlayPane' }
      );
      const labels = L.tileLayer(
        'https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}',
        { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, pane: 'overlayPane' }
      );
      const streets = L.tileLayer(
        'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
        { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }
      );

      satellite.addTo(map);
      labels.addTo(map);

      L.control.layers(
        { 'Satellite': satellite, 'Hybrid': hybrid, 'Street Map': streets },
        { 'Labels': labels },
        { position: 'topright' }
      ).addTo(map);

      const drawnItems = new L.FeatureGroup();
      map.addLayer(drawnItems);
      drawnItemsRef.current = drawnItems;

      // Programmatic draw handlers — no native toolbar shown
      if (!readOnly) {
        const shapeOpts = { color: '#9cd33b', weight: 3, fillColor: '#9cd33b', fillOpacity: 0.2 };
        polygonDrawRef.current = new L.Draw.Polygon(map, {
          allowIntersection: false,
          shapeOptions: shapeOpts,
          showArea: false,
          metric: false,
        });
        rectangleDrawRef.current = new L.Draw.Rectangle(map, { shapeOptions: shapeOpts });
      }

      // Hide midpoint markers (ghost dots between vertices) and attach single-click-delete to real vertices
      const hideMidpointMarkers = (layer) => {
        if (!layer?.editing?._markerGroup) return;
        layer.editing._markerGroup.eachLayer((marker) => {
          const el = marker.getElement?.() || marker._icon;
          if (!el) return;
          if (marker._middleLeft !== undefined || marker._middleRight !== undefined) {
            // Midpoint — hide and disable interaction
            el.style.opacity = '0';
            el.style.pointerEvents = 'none';
          } else {
            // Real vertex — attach single-click delete
            el.style.cursor = 'pointer';
            if (!marker._deleteClickBound) {
              marker._deleteClickBound = true;
              marker.on('click', (ev) => {
                L.DomEvent.stopPropagation(ev);
                const current = layer.getLatLngs()[0];
                if (current.length <= 3) return;
                const ml = marker.getLatLng();
                const idx = current.findIndex((ll) =>
                  Math.abs(ll.lat - ml.lat) < 1e-9 && Math.abs(ll.lng - ml.lng) < 1e-9
                );
                if (idx === -1) return;
                current.splice(idx, 1);
                layer.setLatLngs([current]);
                layer.editing.disable();
                layer.editing.enable();
                setTimeout(() => hideMidpointMarkers(layer), 50);
                recalcAcreage();
              });
            }
          }
        });
      };
      hideMidpointMarkersRef.current = hideMidpointMarkers;

      // Make a polygon selectable (not auto-editing)
      const makeEditable = (layer) => {
        if (!layer.editing) {
          layer.editing = new L.Edit.Poly(layer);
        }
        layer.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          if (activeToolRef.current !== 'select') return;

          // Deselect previous
          if (selectedLayerRef.current && selectedLayerRef.current !== layer) {
            if (editingVerticesRef.current) {
              // Re-enable map dragging
              if (mapInstanceRef.current) {
                mapInstanceRef.current.dragging.enable();
              }
              selectedLayerRef.current.editing?.disable();
              editingVerticesRef.current = false;
              setEditingVertices(false);
            }
            selectedLayerRef.current.setStyle({ weight: 3, dashArray: null, fillOpacity: 0.2 });
          }
          // Select this polygon
          selectedLayerRef.current = layer;
          if (!layer._customId) layer._customId = polygonIdRef.current++;
          setSelectedLayerId(layer._customId);
          layer.setStyle({ weight: 4, dashArray: '8 4', fillOpacity: 0.3 });
        });
      };
      makeEditableRef.current = makeEditable;

      undoRef.current = () => {
        if (!undoStackRef.current.length) return;
        const entry = undoStackRef.current.pop();
        if (entry.type === 'add') {
          if (selectedLayerRef.current === entry.layer) {
            if (editingVerticesRef.current) {
              // Re-enable map dragging
              if (mapInstanceRef.current) {
                mapInstanceRef.current.dragging.enable();
              }
              entry.layer.editing?.disable();
              editingVerticesRef.current = false;
              setEditingVertices(false);
            }
            entry.layer.setStyle({ weight: 3, dashArray: null, fillOpacity: 0.2 });
            selectedLayerRef.current = null;
            setSelectedLayerId(null);
          }
          drawnItems.removeLayer(entry.layer);
        } else if (entry.type === 'delete') {
          entry.layers.forEach((l) => { makeEditable(l); drawnItems.addLayer(l); });
        } else if (entry.type === 'addBatch') {
          entry.layers.forEach((l) => drawnItems.removeLayer(l));
        }
        redoStackRef.current.push(entry);
        setCanUndo(undoStackRef.current.length > 0);
        setCanRedo(true);
        recalcAcreage();
      };

      redoRef.current = () => {
        if (!redoStackRef.current.length) return;
        const entry = redoStackRef.current.pop();
        if (entry.type === 'add') {
          makeEditable(entry.layer);
          drawnItems.addLayer(entry.layer);
        } else if (entry.type === 'delete') {
          entry.layers.forEach((l) => {
            drawnItems.removeLayer(l);
            if (selectedLayerRef.current === l) {
              if (editingVerticesRef.current) {
                // Re-enable map dragging
                if (mapInstanceRef.current) {
                  mapInstanceRef.current.dragging.enable();
                }
                l.editing?.disable();
                editingVerticesRef.current = false;
                setEditingVertices(false);
              }
              l.setStyle({ weight: 3, dashArray: null, fillOpacity: 0.2 });
              selectedLayerRef.current = null;
              setSelectedLayerId(null);
            }
          });
        } else if (entry.type === 'addBatch') {
          entry.layers.forEach((l) => { makeEditable(l); drawnItems.addLayer(l); });
        }
        undoStackRef.current.push(entry);
        setCanUndo(true);
        setCanRedo(redoStackRef.current.length > 0);
        recalcAcreage();
      };

      // Shape completed — auto-select it and return to select mode
      map.on(L.Draw.Event.CREATED, (e) => {
        makeEditable(e.layer);
        drawnItems.addLayer(e.layer);
        undoStackRef.current.push({ type: 'add', layer: e.layer });
        redoStackRef.current = [];
        setCanUndo(true);
        setCanRedo(false);
        recalcAcreage();
        // Select newly drawn shape
        if (!e.layer._customId) e.layer._customId = polygonIdRef.current++;
        selectedLayerRef.current = e.layer;
        setSelectedLayerId(e.layer._customId);
        e.layer.setStyle({ weight: 4, dashArray: '8 4', fillOpacity: 0.3 });
        // Return to select mode
        polygonDrawRef.current?.disable();
        rectangleDrawRef.current?.disable();
        setActiveTool('select');
        activeToolRef.current = 'select';
      });
      map.on(L.Draw.Event.EDITED, () => recalcAcreage());

      // Map background click: snap (when in snap mode) or deselect polygon
      if (!readOnly) map.on('click', async (e) => {
        if (activeToolRef.current === 'snap') {
          const found = await handleSnapClickRef.current(e.latlng.lat, e.latlng.lng);
          if (!found) {
            const popup = L.popup({ closeButton: false, autoClose: true, closeOnClick: true })
              .setLatLng(e.latlng)
              .setContent('<div style="font-size:11px;font-weight:800;color:#94a3b8;text-transform:uppercase;letter-spacing:0.1em">No field found — zoom in closer or draw manually</div>')
              .openOn(map);
            setTimeout(() => map.closePopup(popup), 2500);
          }
          return; // Stay in snap mode so user can snap more fields
        }

        if (activeToolRef.current === 'select' && selectedLayerRef.current) {
          if (editingVerticesRef.current) {
            selectedLayerRef.current.editing?.disable();
            selectedLayerRef.current.setStyle({ weight: 3, dashArray: null, fillOpacity: 0.2 });
            editingVerticesRef.current = false;
            setEditingVertices(false);
          } else {
            selectedLayerRef.current.setStyle({ weight: 3, dashArray: null, fillOpacity: 0.2 });
          }
          selectedLayerRef.current = null;
          setSelectedLayerId(null);
        }
      });

      // Load existing KML boundary if present
      if (initialKml) {
        const matches = [...initialKml.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
        matches.forEach((m) => {
          const pts = (m[1] || '').trim().split(/\s+/).map((pair) => {
            const [lonS, latS] = pair.split(',');
            const lat = parseFloat(latS);
            const lon = parseFloat(lonS);
            return (!isNaN(lat) && !isNaN(lon)) ? L.latLng(lat, lon) : null;
          }).filter(Boolean);
          if (pts.length >= 3) {
            const poly = L.polygon(pts, {
              color: '#9cd33b', weight: 3, fillColor: '#9cd33b', fillOpacity: 0.2,
            });
            if (!readOnly) makeEditable(poly);
            drawnItems.addLayer(poly);
          }
        });
        if (drawnItems.getLayers().length > 0) {
          map.fitBounds(drawnItems.getBounds(), { padding: [40, 40] });
          recalcAcreage();
        }
      }

      const lat = parseFloat(initialLat);
      const lon = parseFloat(initialLon);
      // Non-editable outline so the user can see where the logged field sits while drawing.
      const referenceRings = parseKmlCoords(referenceKml);
      referenceRings.forEach((pts) => L.polygon(pts, { color: '#ffffff', weight: 2, dashArray: '6 4', fill: false, interactive: false }).addTo(map));
      if (referenceRings.length > 0 && drawnItems.getLayers().length === 0) {
        map.fitBounds(L.latLngBounds(referenceRings.flat()), { padding: [40, 40] });
      } else if (!isNaN(lat) && !isNaN(lon)) {
        map.setView([lat, lon], 16);
      } else if (!initialKml || drawnItems.getLayers().length === 0) {
        map.setView([39.82, -98.57], 5);
        if (navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              if (mapInstanceRef.current)
                mapInstanceRef.current.setView([pos.coords.latitude, pos.coords.longitude], 14);
            },
            () => {},
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
          );
        }
      }

      mapInstanceRef.current = map;
      setTimeout(() => map.invalidateSize(), 100);
    }, 50);

    return () => {
      clearTimeout(timer);
      polygonDrawRef.current?.disable();
      rectangleDrawRef.current?.disable();
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
        drawnItemsRef.current = null;
      }
    };
  }, [open, initialLat, initialLon, initialKml, referenceKml, recalcAcreage, readOnly]);

  // Build chemical color map (stable across renders)
  const chemColorMap = useRef({});
  const customerFields = useMemo(() => {
    const grouped = {};
    chemColorMap.current = {};
    workOrders.forEach((wo) => {
      if (!wo.kmlData || !wo.customer) return;
      const polys = parseKmlCoords(wo.kmlData);
      if (polys.length === 0) return;
      const color = getChemColor(wo.chemical, chemColorMap.current);
      if (!grouped[wo.customer]) grouped[wo.customer] = [];
      grouped[wo.customer].push({ ...wo, polys, color });
    });
    return grouped;
  }, [workOrders]);

  // Render / remove overlay fields on toggle
  useEffect(() => {
    if (!mapInstanceRef.current) return;
    const map = mapInstanceRef.current;
    // Remove existing overlays
    overlayLayersRef.current.forEach((l) => map.removeLayer(l));
    overlayLayersRef.current = [];

    if (!showAllFields) return;

    const bounds = L.latLngBounds([]);
    Object.values(customerFields).flat().forEach((wo) => {
      wo.polys.forEach((pts) => {
        const latlngs = pts.map(([lat, lon]) => L.latLng(lat, lon));
        const poly = L.polygon(latlngs, {
          color: wo.color,
          weight: 2,
          fillColor: wo.color,
          fillOpacity: 0.25,
          interactive: true,
        });
        poly.bindTooltip(
          `<div style="font-size:11px"><b>${wo.customer}</b><br/>${wo.chemical || 'No chemical'} · ${wo.acres || '?'} ac<br/><span style="opacity:0.6">${wo.title || ''}</span></div>`,
          { sticky: true }
        );
        poly.addTo(map);
        overlayLayersRef.current.push(poly);
        bounds.extend(poly.getBounds());
      });
    });
    if (bounds.isValid() && overlayLayersRef.current.length > 0) {
      map.fitBounds(bounds, { padding: [60, 60] });
    }
  }, [showAllFields, customerFields]);

  // Keep handleSnapClick ref fresh for the map click closure
  const handleSnapClickRef = useRef(handleSnapClick);
  useEffect(() => { handleSnapClickRef.current = handleSnapClick; }, [handleSnapClick]);

  // Tool management — activates the right draw handler
  const handleToolChange = useCallback((tool) => {
    polygonDrawRef.current?.disable();
    rectangleDrawRef.current?.disable();
    setActiveTool(tool);
    activeToolRef.current = tool;
    if (tool === 'polygon') polygonDrawRef.current?.enable();
    else if (tool === 'rectangle') rectangleDrawRef.current?.enable();
  }, []);

  // Escape key cancels active draw or deselects
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        polygonDrawRef.current?.disable();
        rectangleDrawRef.current?.disable();
        if (activeToolRef.current !== 'select') {
          setActiveTool('select');
          activeToolRef.current = 'select';
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Vertex editing actions (called from the action bar in JSX)
  const startVertexEdit = useCallback(() => {
    if (!selectedLayerRef.current) return;
    const layer = selectedLayerRef.current;
    if (!layer.editing) layer.editing = new L.Edit.Poly(layer);
    // Disable map dragging to allow vertex dragging
    if (mapInstanceRef.current) {
      mapInstanceRef.current.dragging.disable();
    }
    layer.editing.enable();
    layer.setStyle({ weight: 2, dashArray: '6 4', fillOpacity: 0.25 });
    editingVerticesRef.current = true;
    setEditingVertices(true);
    setTimeout(() => hideMidpointMarkersRef.current?.(layer), 50);
    layer.on('edit', () => {
      recalcAcreage();
      setTimeout(() => hideMidpointMarkersRef.current?.(layer), 50);
    });
  }, [recalcAcreage]);

  const doneVertexEdit = useCallback(() => {
    if (!selectedLayerRef.current) return;
    // Re-enable map dragging
    if (mapInstanceRef.current) {
      mapInstanceRef.current.dragging.enable();
    }
    selectedLayerRef.current.editing?.disable();
    selectedLayerRef.current.setStyle({ weight: 4, dashArray: '8 4', fillOpacity: 0.3 });
    editingVerticesRef.current = false;
    setEditingVertices(false);
    recalcAcreage();
  }, [recalcAcreage]);

  const deselectPolygon = useCallback(() => {
    if (!selectedLayerRef.current) return;
    if (editingVerticesRef.current) {
      // Re-enable map dragging
      if (mapInstanceRef.current) {
        mapInstanceRef.current.dragging.enable();
      }
      selectedLayerRef.current.editing?.disable();
      editingVerticesRef.current = false;
      setEditingVertices(false);
    }
    selectedLayerRef.current.setStyle({ weight: 3, dashArray: null, fillOpacity: 0.2 });
    selectedLayerRef.current = null;
    setSelectedLayerId(null);
  }, []);

  const deleteSelectedPolygon = useCallback(() => {
    if (!drawnItemsRef.current || !selectedLayerRef.current) return;
    const layer = selectedLayerRef.current;
    if (editingVerticesRef.current) {
      // Re-enable map dragging
      if (mapInstanceRef.current) {
        mapInstanceRef.current.dragging.enable();
      }
      layer.editing?.disable();
      editingVerticesRef.current = false;
      setEditingVertices(false);
    }
    drawnItemsRef.current.removeLayer(layer);
    undoStackRef.current.push({ type: 'delete', layers: [layer] });
    redoStackRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
    selectedLayerRef.current = null;
    setSelectedLayerId(null);
    recalcAcreage();
  }, [recalcAcreage]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undoRef.current?.(); }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) { e.preventDefault(); redoRef.current?.(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const handleApply = () => {
    if (!drawnItemsRef.current) return;

    // Finalize any active vertex editing
    if (selectedLayerRef.current && editingVerticesRef.current) {
      // Re-enable map dragging
      if (mapInstanceRef.current) {
        mapInstanceRef.current.dragging.enable();
      }
      selectedLayerRef.current.editing?.disable();
      editingVerticesRef.current = false;
      setEditingVertices(false);
    }

    const allPoints = [];
    drawnItemsRef.current.eachLayer((layer) => {
      if (layer instanceof L.Polygon) {
        const latlngs = layer.getLatLngs()[0];
        latlngs.forEach((ll) => allPoints.push([ll.lat, ll.lng]));
      }
    });

    if (allPoints.length < 3) {
      onClose();
      return;
    }

    // Get centroid
    const centLat = allPoints.reduce((s, p) => s + p[0], 0) / allPoints.length;
    const centLon = allPoints.reduce((s, p) => s + p[1], 0) / allPoints.length;

    // Build KML from all drawn polygons
    const polygons = [];
    drawnItemsRef.current.eachLayer((layer) => {
      if (layer instanceof L.Polygon) {
        polygons.push(layer.getLatLngs()[0].map((ll) => [ll.lat, ll.lng]));
      }
    });

    let kmlStr;
    if (polygons.length === 1) {
      kmlStr = pointsToKml(polygons[0]);
    } else {
      // Multi-polygon KML
      const placemarks = polygons.map((pts, i) => {
        const coordStr = pts.map(([lat, lon]) => `${lon},${lat},0`).join(' ');
        const first = pts[0];
        const closed = `${coordStr} ${first[1]},${first[0]},0`;
        return `    <Placemark><name>Field ${i + 1}</name><Polygon><outerBoundaryIs><LinearRing><coordinates>${closed}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
      }).join('\n');
      kmlStr = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n  <Document>\n    <name>Field Boundaries</name>\n${placemarks}\n  </Document>\n</kml>`;
    }

    onApply({
      kmlData: kmlStr,
      kmlFileName: 'drawn-boundary.kml',
      finalLat: centLat.toFixed(6),
      finalLon: centLon.toFixed(6),
      acres: Math.round(acreage * 10) / 10,
    });
    onClose();
  };

  const clearAll = () => {
    if (selectedLayerRef.current) {
      if (editingVerticesRef.current) {
        // Re-enable map dragging
        if (mapInstanceRef.current) {
          mapInstanceRef.current.dragging.enable();
        }
        selectedLayerRef.current.editing?.disable();
        editingVerticesRef.current = false;
        setEditingVertices(false);
      }
      selectedLayerRef.current = null;
      setSelectedLayerId(null);
    }
    if (drawnItemsRef.current) {
      drawnItemsRef.current.clearLayers();
      setAcreage(0);
      setPointCount(0);
    }
  };

  // Lock page scroll while the modal is open (prevents #root overflow-y:auto scrollbar showing through)
  useEffect(() => {
    if (!open) return;
    const root = document.getElementById('root');
    const prevOverflow = root ? root.style.overflow : '';
    const prevBodyOverflow = document.body.style.overflow;
    if (root) root.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      if (root) root.style.overflow = prevOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
  }, [open]);

  if (!open) return null;

  const toolButtons = [
    { tool: 'select', icon: <MousePointerClick size={13} />, label: 'Select', title: 'Select / Pan — click a field to select it' },
    { tool: 'snap',   icon: <Crosshair size={13} />,         label: 'Snap',   title: 'Snap to Field — click anywhere to auto-detect boundary' },
    { tool: 'polygon',icon: <Pencil size={13} />,            label: 'Polygon',title: 'Draw Polygon — click to place vertices, double-click to finish' },
    { tool: 'rectangle',icon:<Square size={13} />,           label: 'Rect',   title: 'Draw Rectangle — click and drag' },
  ];

  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 9999, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: '#020617', touchAction: 'none' }}>
        {/* Header */}
        <div className="flex items-center gap-3 px-4 py-2.5 border-b border-slate-800/60 bg-slate-900/90 backdrop-blur-sm shrink-0">
          <MapPin size={16} className="text-[#9cd33b] shrink-0" />
          <span className="text-[11px] font-black uppercase tracking-widest text-slate-200 shrink-0 hidden sm:inline">Field Mapper</span>
          <div className="flex-1 max-w-md mx-2">
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
              <input
                type="text"
                placeholder="Search location..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-800/60 border border-slate-700/50 rounded-lg text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-[#9cd33b]/40 transition-colors"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
              />
            </div>
          </div>
          <button type="button" onClick={handleSearch} disabled={searching} className="px-3 py-1.5 bg-[#9cd33b] text-[#020617] rounded-lg text-[9px] font-black uppercase tracking-widest hover:bg-[#8ac22a] transition-colors disabled:opacity-50 shrink-0">
            {searching ? '...' : 'Go'}
          </button>
          {acreage > 0 && (
            <span className="text-xs font-black text-[#9cd33b] bg-[#9cd33b]/10 border border-[#9cd33b]/20 px-3 py-1 rounded-lg shrink-0 hidden sm:flex items-center gap-1.5">
              {acreage.toFixed(1)} ac
            </span>
          )}
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0 ml-auto">
            <X size={16} />
          </button>
        </div>

        {/* Map + Sidebar container */}
        <div style={{ flex: '1 1 0', minHeight: 0, display: 'flex', overflow: 'hidden', position: 'relative' }}>
          {/* Sidebar */}
          {sidebarOpen && (
            <div className="w-64 shrink-0 bg-slate-950/95 backdrop-blur-sm border-r border-slate-800/60 flex flex-col z-10 overflow-hidden">
              <div className="px-3 py-2.5 border-b border-slate-800/60 flex items-center justify-between">
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-400">Fields by Customer</span>
                <button type="button" onClick={() => setSidebarOpen(false)} className="p-1 rounded text-slate-500 hover:text-white transition-colors">
                  <X size={12} />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto scrollbar-thin">
                {Object.keys(customerFields).length === 0 ? (
                  <div className="p-4 text-[10px] text-slate-500 uppercase tracking-widest">No work orders with field boundaries</div>
                ) : (
                  Object.entries(customerFields).map(([customer, fields]) => (
                    <div key={customer} className="border-b border-slate-800/30">
                      <button
                        type="button"
                        className="w-full flex items-center gap-2 px-3 py-2.5 text-left hover:bg-slate-800/30 transition-colors"
                        onClick={() => setExpandedCustomers((p) => ({ ...p, [customer]: !p[customer] }))}
                      >
                        {expandedCustomers[customer] ? <ChevronDown size={11} className="text-slate-500 shrink-0" /> : <ChevronRight size={11} className="text-slate-500 shrink-0" />}
                        <span className="text-[10px] font-bold text-slate-200 truncate flex-1">{customer}</span>
                        <span className="text-[9px] text-slate-600 font-bold tabular-nums">{fields.length}</span>
                      </button>
                      {expandedCustomers[customer] && (
                        <div className="pb-1">
                          {fields.map((wo) => (
                            <button key={wo.id} type="button" className="w-full flex items-center gap-2 px-3 py-1.5 pl-7 text-left hover:bg-slate-800/30 transition-colors"
                              onClick={() => { if (!mapInstanceRef.current) return; const pts = wo.polys[0]; if (pts) mapInstanceRef.current.fitBounds(L.latLngBounds(pts.map(([lat, lon]) => L.latLng(lat, lon))), { padding: [80, 80] }); }}>
                              <span className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-white/10" style={{ background: wo.color }} />
                              <div className="flex-1 min-w-0">
                                <div className="text-[9px] font-semibold text-slate-300 truncate">{wo.chemical || 'No chemical'}</div>
                                <div className="text-[8px] text-slate-500 truncate">{wo.title} · {wo.acres || '?'} ac</div>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
              {Object.keys(chemColorMap.current).length > 0 && (
                <div className="px-3 py-2.5 border-t border-slate-800/60 shrink-0">
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {Object.entries(chemColorMap.current).map(([chem, color]) => (
                      <span key={chem} className="flex items-center gap-1">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />
                        <span className="text-[8px] text-slate-500">{chem}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Map container */}
          <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, position: 'relative', overflow: 'hidden' }}>
            {/* Map canvas */}
            <div ref={mapRef} style={{ position: 'absolute', inset: 0, touchAction: 'none' }} />

            {/* ── Tool Palette (left side, below zoom controls) ── */}
            {!readOnly && (
              <div className="absolute top-20 left-2 z-[1000] flex flex-col gap-1">
                {toolButtons.map(({ tool, icon, label, title }) => (
                  <button
                    key={tool}
                    type="button"
                    title={title}
                    onClick={() => handleToolChange(tool)}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[9px] font-bold border backdrop-blur-sm shadow-sm transition-all whitespace-nowrap ${
                      activeTool === tool
                        ? 'bg-[#9cd33b]/20 border-[#9cd33b]/50 text-[#9cd33b] shadow-[0_0_8px_rgba(156,211,59,0.2)]'
                        : 'bg-slate-900/85 border-slate-700/60 text-slate-400 hover:text-slate-200 hover:bg-slate-800/85'
                    }`}
                  >
                    {icon}
                    <span className="hidden md:inline">{label}</span>
                  </button>
                ))}
                {/* Import file */}
                <button
                  type="button"
                  title="Import KML or GeoJSON file"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[9px] font-bold border bg-slate-900/85 border-slate-700/60 text-slate-400 hover:text-purple-300 hover:bg-slate-800/85 backdrop-blur-sm shadow-sm transition-all whitespace-nowrap"
                >
                  <Upload size={13} />
                  <span className="hidden md:inline">Import</span>
                </button>
                {/* All Fields toggle */}
                {Object.keys(customerFields).length > 0 && (
                  <button
                    type="button"
                    onClick={() => { setShowAllFields((p) => !p); if (!showAllFields) setSidebarOpen(true); }}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[9px] font-bold border backdrop-blur-sm shadow-sm transition-all whitespace-nowrap ${
                      showAllFields ? 'bg-blue-500/20 border-blue-400/40 text-blue-300' : 'bg-slate-900/85 border-slate-700/60 text-slate-400 hover:text-slate-200 hover:bg-slate-800/85'
                    }`}
                  >
                    {showAllFields ? <Eye size={13} /> : <EyeOff size={13} />}
                    <span className="hidden md:inline">{showAllFields ? 'Fields ON' : 'All Fields'}</span>
                  </button>
                )}
              </div>
            )}

            {/* ── Selected polygon action bar ── */}
            {selectedLayerId !== null && !snapping && (
              <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-[1000] bg-slate-900/95 backdrop-blur-sm border border-amber-500/30 rounded-lg px-3 py-1.5 flex items-center gap-2 shadow-xl pointer-events-auto">
                {editingVertices ? (
                  <>
                    <span className="text-[10px] text-amber-400 font-bold shrink-0">Drag to move · Click vertex to delete</span>
                    <button type="button" onClick={doneVertexEdit}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#9cd33b]/20 border border-[#9cd33b]/40 text-[9px] text-[#9cd33b] font-bold hover:bg-[#9cd33b]/30 transition-colors">
                      <CheckCheck size={10} /> Done
                    </button>
                  </>
                ) : (
                  <>
                    <span className="text-[10px] text-slate-300 font-semibold shrink-0">Field selected{acreage > 0 ? ` · ${acreage.toFixed(1)} ac` : ''}</span>
                    <button type="button" onClick={startVertexEdit}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800/80 border border-slate-700/50 text-[9px] text-slate-200 font-bold hover:bg-slate-700/80 transition-colors">
                      <Pencil size={10} /> Edit Vertices
                    </button>
                  </>
                )}
                <button type="button" onClick={deleteSelectedPolygon}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-red-500/15 border border-red-500/30 text-[9px] text-red-400 font-bold hover:bg-red-500/25 transition-colors">
                  <Trash2 size={10} /> Delete
                </button>
                <button type="button" onClick={deselectPolygon} className="p-0.5 rounded text-slate-500 hover:text-slate-300 transition-colors ml-1">
                  <X size={11} />
                </button>
              </div>
            )}

            {/* Loading spinner while snap is in progress */}
            {snapping && (
              <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-[1000] bg-slate-900/90 backdrop-blur-sm border border-[#9cd33b]/20 rounded-lg px-4 py-2 flex items-center gap-2 shadow-lg pointer-events-none">
                <Loader2 size={13} className="text-[#9cd33b] animate-spin" />
                <span className="text-[10px] text-[#9cd33b] font-bold">Querying field boundaries...</span>
              </div>
            )}

            {/* Snap mode instruction */}
            {!readOnly && activeTool === 'snap' && !snapping && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-[1000] bg-slate-900/90 backdrop-blur-sm border border-[#9cd33b]/20 rounded-lg px-5 py-2 pointer-events-none shadow-lg">
                <p className="text-[10px] text-[#9cd33b] font-bold text-center">
                  Click anywhere on a field to auto-snap its boundary · <span className="text-slate-400 font-normal">Esc to cancel</span>
                </p>
              </div>
            )}

            {/* Empty state instruction */}
            {!readOnly && pointCount === 0 && !snapping && activeTool === 'select' && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-[1000] bg-slate-900/85 backdrop-blur-sm border border-slate-700/40 rounded-lg px-5 py-2.5 pointer-events-none shadow-lg max-w-sm">
                <p className="text-[10px] text-slate-300 font-medium text-center leading-relaxed">
                  Use <span className="text-[#9cd33b] font-bold">Snap</span> to auto-detect a field boundary, <span className="text-amber-400 font-bold">Polygon</span> to draw, or <span className="text-purple-400 font-bold">Import</span> for a KML file
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        {readOnly ? (
          <div className="flex items-center justify-end px-4 py-2 border-t border-slate-800/60 bg-slate-900/90 backdrop-blur-sm shrink-0">
            {acreage > 0 && <span className="text-xs font-black text-[#9cd33b] mr-auto">{acreage.toFixed(1)} ac</span>}
            <button type="button" onClick={onClose} className="px-4 py-1.5 rounded-lg bg-slate-800/60 border border-slate-700/50 text-slate-300 text-[10px] font-bold hover:bg-slate-700/60 transition-colors">Close</button>
          </div>
        ) : (
          <div className="flex items-center justify-between px-4 py-2 border-t border-slate-800/60 bg-slate-900/90 backdrop-blur-sm shrink-0">
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => undoRef.current?.()} disabled={!canUndo} title="Undo (Ctrl+Z)" className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800/60 border border-slate-700/50 text-slate-400 text-[9px] font-bold hover:bg-slate-700/60 transition-colors disabled:opacity-30 disabled:cursor-not-allowed">
                <Undo2 size={12} /> Undo
              </button>
              <button type="button" onClick={() => redoRef.current?.()} disabled={!canRedo} title="Redo (Ctrl+Y)" className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800/60 border border-slate-700/50 text-slate-400 text-[9px] font-bold hover:bg-slate-700/60 transition-colors disabled:opacity-30 disabled:cursor-not-allowed">
                <Redo2 size={12} /> Redo
              </button>
              <button type="button" onClick={clearAll} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400 text-[9px] font-bold hover:bg-red-500/20 transition-colors">
                <Trash2 size={12} /> Clear All
              </button>
              {pointCount > 0 && (
                <span className="text-[10px] text-slate-500 font-medium tabular-nums">
                  {pointCount} pts · {acreage.toFixed(1)} ac
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={onClose} className="px-4 py-1.5 rounded-lg bg-slate-800/60 border border-slate-700/50 text-slate-300 text-[10px] font-bold hover:bg-slate-700/60 transition-colors">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApply}
                disabled={acreage === 0}
                className="px-4 py-1.5 rounded-lg bg-gradient-to-r from-[#9cd33b] to-[#7ab02b] text-[#020617] text-[10px] font-black uppercase tracking-wider hover:shadow-[0_0_15px_rgba(156,211,59,0.3)] transition-all disabled:opacity-30 disabled:cursor-not-allowed"
              >
                Apply ({acreage.toFixed(1)} ac)
              </button>
            </div>
          </div>
        )}
    </div>,
    document.body
  );
};

export default FieldMapper;

