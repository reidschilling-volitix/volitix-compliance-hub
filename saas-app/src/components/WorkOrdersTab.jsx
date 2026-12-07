import { useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Briefcase, Search, Pencil, Trash2, ChevronUp, ChevronDown, Plane, MapPin, User, ChevronRight, Calendar, Eye, Navigation, Plus, X, Globe } from 'lucide-react';
import { tw, FormCard, Input, Select, Button } from './ui/components';
import L from 'leaflet';
import FieldMapper from './FieldMapper';
import WorkOrderViewModal from './WorkOrderViewModal.jsx';
import NotamCoverageBadge from './NotamCoverageBadge';
import { parseKmlPolygons } from '../utils/geometry';

const STATUSES = ['Pending Dispatch', 'Scheduled', 'In Progress', 'Paused (Weather Hold)', 'Completed'];

const makeEditField = () => ({ _fid: `f-${Date.now()}-${Math.random().toString(36).slice(2)}`, name: '', acres: '', kmlData: null, kmlFileName: '', latDec: '', lonDec: '', finalLat: '', finalLon: '', products: [''], appRate: '' });

// Reconstruct a fields[] array for legacy work orders that predate multi-field support,
// so nothing on the original record is lost when editing.
const normalizeFieldsForEdit = (wo) => {
  if (Array.isArray(wo.fields) && wo.fields.length > 0) return wo.fields;
  return [{
    _fid: wo.id || `f-${Date.now()}`,
    name: wo.locationName || wo.title || '',
    acres: wo.acres || '',
    kmlData: wo.kmlData || null,
    kmlFileName: wo.kmlFileName || '',
    latDec: wo.latDec || '',
    lonDec: wo.lonDec || '',
    finalLat: wo.finalLat || wo.latDec || '',
    finalLon: wo.finalLon || wo.lonDec || '',
    products: Array.isArray(wo.products) && wo.products.length > 0 ? wo.products : (wo.chemical ? [wo.chemical] : ['']),
    appRate: wo.appRate || '',
  }];
};

/* Inline Leaflet map for single-field boundary display */
const LeafletFieldEmbed = ({ field }) => {
  const ref = useRef(null);
  const mapRef = useRef(null);
  useEffect(() => {
    if (!ref.current) return;
    if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; }
    const m = L.map(ref.current, { zoomControl: true, attributionControl: false });
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21 }).addTo(m);
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, pane: 'overlayPane' }).addTo(m);
    mapRef.current = m;
    const bounds = [];
    if (field?.kmlData) {
      const matches = [...field.kmlData.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
      matches.forEach((match) => {
        const pts = match[1].trim().split(/\s+/).map((pair) => {
          const [lonS, latS] = pair.split(',');
          const lat = parseFloat(latS); const lon = parseFloat(lonS);
          return (!isNaN(lat) && !isNaN(lon)) ? [lat, lon] : null;
        }).filter(Boolean);
        if (pts.length >= 3) {
          L.polygon(pts, { color: '#9cd33b', weight: 2, fillColor: '#9cd33b', fillOpacity: 0.2 }).addTo(m);
          pts.forEach((p) => bounds.push(p));
        }
      });
    }
    const lat = parseFloat(field?.finalLat || field?.latDec);
    const lon = parseFloat(field?.finalLon || field?.lonDec);
    if (!isNaN(lat) && !isNaN(lon)) {
      L.circleMarker([lat, lon], { radius: 6, color: '#9cd33b', fillColor: '#9cd33b', fillOpacity: 0.9, weight: 2 }).addTo(m);
      if (!bounds.length) bounds.push([lat, lon]);
    }
    if (bounds.length) m.fitBounds(bounds, { padding: [30, 30], maxZoom: 17 });
    else m.setView([39.82, -98.57], 4);
    return () => { if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field?.kmlData, field?.latDec, field?.finalLat]);
  return <div ref={ref} style={{ width: '100%', height: '100%', minHeight: 360 }} />;
};

// A work order has "loggable fields" if it has more than one field entry, or a single field
// whose KML boundary actually contains multiple polygons (e.g. one file drawn for several fields).
const hasMultipleFieldBoundaries = (wo) => {
  if (!Array.isArray(wo.fields) || wo.fields.length === 0) return false;
  if (wo.fields.length > 1) return true;
  return parseKmlPolygons(wo.fields[0]?.kmlData).length > 1;
};

const NEXT_STATUS = {
  'Pending Dispatch': 'Scheduled',
  'Scheduled': 'In Progress',
  'In Progress': 'Completed',
  'Paused (Weather Hold)': 'In Progress',
  'Completed': null,
};

const statusColor = (status) => {
  switch (status) {
    case 'Pending Dispatch': return 'bg-slate-800/80 text-slate-300 border-slate-700';
    case 'Scheduled': return 'bg-[#9cd33b]/10 text-[#9cd33b] border-[#9cd33b]/20';
    case 'In Progress': return 'bg-blue-500/10 text-blue-400 border-blue-500/20';
    case 'Paused (Weather Hold)': return 'bg-amber-500/10 text-amber-400 border-amber-500/20';
    case 'Completed': return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
    default: return 'bg-slate-800/80 text-slate-300 border-slate-700';
  }
};

const WorkOrdersTab = ({ workOrders, setWorkOrders, notify, onLogMission, onBulkQueue, onLogFields, teamMembers = [], customUser, defaultLat, defaultLon, notams, tzOffset }) => {
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('All');
  const [sortField, setSortField] = useState('date');
  const [sortDir, setSortDir] = useState('desc');
  const [editingWo, setEditingWo] = useState(null);
  const [mapWo, setMapWo] = useState(null);
  const [mapFieldIdx, setMapFieldIdx] = useState(0);
  const [viewDetailWo, setViewDetailWo] = useState(null);
  const [assigningId, setAssigningId] = useState(null); // work order id with open pilot picker
  const [assignPickValue, setAssignPickValue] = useState('');
  const [mergeSelectedIds, setMergeSelectedIds] = useState([]);
  const [mergeMode, setMergeMode] = useState(false);
  const [catchUpSelectedIds, setCatchUpSelectedIds] = useState([]);
  const [catchUpMode, setCatchUpMode] = useState(false);
  const [activeMapFieldIdx, setActiveMapFieldIdx] = useState(null);
  const kmlRefs = useRef({});

  const userRole = customUser?.role || '';
  const isManager = userRole === 'Manager';
  const isPilot = userRole === 'Pilot';
  const isDispatcher = userRole === 'Dispatcher';

  const pilots = useMemo(() =>
    teamMembers.filter((m) => !m.role || m.role === 'Pilot' || m.role === 'pilot' || m.role === 'Manager' || m.role === 'manager' || m.role === 'Admin' || m.role === 'admin' || m.role === 'Owner' || m.role === 'owner'),
    [teamMembers]
  );

  const getDisplayName = (m) => m.name || m.displayName || m.username || m.email || 'Unknown';

  const handleAssignPilot = (id, pilot) => {
    setWorkOrders((prev) => prev.map((w) => w.id === id ? { ...w, assignedPilot: pilot } : w));
    notify(`Assigned to ${pilot || 'unassigned'}.`, 'success');
    setAssigningId(null);
    setAssignPickValue('');
  };

  const toggleSort = (field) => {
    if (sortField === field) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortField(field); setSortDir('asc'); }
  };

  const SortIcon = ({ field }) => {
    if (sortField !== field) return null;
    return sortDir === 'asc' ? <ChevronUp size={10} className="inline ml-1" /> : <ChevronDown size={10} className="inline ml-1" />;
  };

  const handleStatusChange = (id, newStatus) => {
    setWorkOrders((prev) =>
      prev.map((w) => {
        if (w.id !== id) return w;
        const isNowScheduled = ['Scheduled', 'In Progress', 'Paused (Weather Hold)', 'Completed'].includes(newStatus);
        return { ...w, status: newStatus, isScheduled: isNowScheduled };
      })
    );
    notify(`Status updated to "${newStatus}".`, 'success');
  };

  const handleAdvanceStatus = (wo) => {
    const next = NEXT_STATUS[wo.status];
    if (next) handleStatusChange(wo.id, next);
  };

  const handleDelete = (id) => {
    if (!window.confirm('Delete this work order? This cannot be undone.')) return;
    setWorkOrders((prev) => prev.filter((w) => w.id !== id));
    notify('Work order deleted.', 'success');
  };

  const handleEditSave = () => {
    if (!editingWo) return;
    const fields = editingWo.fields && editingWo.fields.length > 0 ? editingWo.fields : normalizeFieldsForEdit(editingWo);
    const totalAcres = fields.reduce((sum, f) => sum + (parseFloat(f.acres) || 0), 0);
    const allProducts = [...new Set(fields.flatMap((f) => (f.products || []).filter(Boolean)))];
    const normalizedProducts = allProducts.length > 0 ? allProducts : (editingWo.chemical ? [editingWo.chemical] : []);
    const firstField = fields[0] || {};
    const saved = {
      ...editingWo,
      fields,
      acres: String(totalAcres.toFixed(2)),
      products: normalizedProducts,
      chemical: normalizedProducts[0] || editingWo.chemical || '',
      finalLat: firstField.finalLat || firstField.latDec || editingWo.finalLat || '',
      finalLon: firstField.finalLon || firstField.lonDec || editingWo.finalLon || '',
      latDec: firstField.finalLat || firstField.latDec || editingWo.latDec || '',
      lonDec: firstField.finalLon || firstField.lonDec || editingWo.lonDec || '',
    };
    setWorkOrders((prev) => prev.map((w) => (w.id === editingWo.id ? { ...w, ...saved } : w)));
    notify('Work order updated.', 'success');
    setEditingWo(null);
  };

  const updateEditField = (idx, patch) => {
    setEditingWo((prev) => {
      const fields = [...(Array.isArray(prev.fields) && prev.fields.length > 0 ? prev.fields : normalizeFieldsForEdit(prev))];
      fields[idx] = { ...fields[idx], ...patch };
      return { ...prev, fields };
    });
  };

  const addEditField = () => {
    setEditingWo((prev) => {
      const fields = Array.isArray(prev.fields) && prev.fields.length > 0 ? prev.fields : normalizeFieldsForEdit(prev);
      return { ...prev, fields: [...fields, makeEditField()] };
    });
  };

  const removeEditField = (idx) => {
    setEditingWo((prev) => {
      const fields = [...(Array.isArray(prev.fields) && prev.fields.length > 0 ? prev.fields : normalizeFieldsForEdit(prev))];
      fields.splice(idx, 1);
      return { ...prev, fields: fields.length > 0 ? fields : [makeEditField()] };
    });
  };

  const handleEditKml = (idx, e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      updateEditField(idx, { kmlData: ev.target?.result || null, kmlFileName: file.name });
      notify(`Boundary file attached to Field ${idx + 1}.`, 'success');
    };
    reader.readAsText(file);
  };

  const toggleMergeSelection = (id) => {
    setMergeSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleMergeAndLog = () => {
    const selected = workOrders.filter((w) => mergeSelectedIds.includes(w.id));
    if (selected.length < 2) return notify('Select at least 2 work orders to merge for logging.', 'error');
    onLogMission(selected);
    setMergeSelectedIds([]);
    setMergeMode(false);
  };

  const toggleCatchUpSelection = (id) => {
    setCatchUpSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const startCatchUpLogging = () => {
    const selected = workOrders.filter((workOrder) => catchUpSelectedIds.includes(workOrder.id));
    if (selected.length === 0) return notify('Select at least one Pending Dispatch or Scheduled work order.', 'error');
    onBulkQueue(selected);
    setCatchUpSelectedIds([]);
    setCatchUpMode(false);
  };

  const filtered = useMemo(() => {
    let result = [...workOrders];
    if (filterStatus !== 'All') result = result.filter((w) => w.status === filterStatus);
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((w) =>
        (w.title || '').toLowerCase().includes(q) ||
        (w.customer || '').toLowerCase().includes(q) ||
        (w.createdBy || '').toLowerCase().includes(q)
      );
    }
    const dir = sortDir === 'asc' ? 1 : -1;
    result.sort((a, b) => {
      switch (sortField) {
        case 'date': return (a.date || '').localeCompare(b.date || '') * dir;
        case 'customer': return (a.customer || '').toLowerCase().localeCompare((b.customer || '').toLowerCase()) * dir;
        case 'status': return (a.status || '').localeCompare(b.status || '') * dir;
        case 'acres': return ((parseFloat(a.acres) || 0) - (parseFloat(b.acres) || 0)) * dir;
        default: return 0;
      }
    });
    return result;
  }, [workOrders, filterStatus, search, sortField, sortDir]);

  const counts = useMemo(() => {
    const c = {};
    STATUSES.forEach((s) => { c[s] = workOrders.filter((w) => w.status === s).length; });
    c['All'] = workOrders.length;
    return c;
  }, [workOrders]);

  const unassignedCount = useMemo(() =>
    workOrders.filter((w) => !w.assignedPilot && w.status !== 'Completed').length,
    [workOrders]
  );

  const viewableFields = useMemo(() => {
    if (!mapWo) return [];
    if (Array.isArray(mapWo.fields) && mapWo.fields.length > 0) {
      return mapWo.fields.filter((f) => f.kmlData || (f.latDec && f.lonDec) || (f.finalLat && f.finalLon));
    }
    if (mapWo.kmlData || (mapWo.finalLat && mapWo.finalLon) || (mapWo.latDec && mapWo.lonDec)) {
      return [{ _fid: 'legacy', name: mapWo.locationName || mapWo.title || 'Field', kmlData: mapWo.kmlData, kmlFileName: mapWo.kmlFileName, latDec: mapWo.finalLat || mapWo.latDec, lonDec: mapWo.finalLon || mapWo.lonDec, finalLat: mapWo.finalLat, finalLon: mapWo.finalLon }];
    }
    return [];
  }, [mapWo]);

  // ── Full-page edit view ──────────────────────────────────────────────────
  if (editingWo) {
    return (
      <FormCard
        title={editingWo.title || editingWo.customer || 'Edit Work Order'}
        icon={Briefcase}
        onSubmit={handleEditSave}
        submitLabel="Save Changes"
        onCancel={() => setEditingWo(null)}
        onSecondarySubmit={onLogMission ? () => { handleEditSave(); onLogMission(editingWo); } : undefined}
        secondarySubmitLabel={onLogMission ? <span className="flex items-center gap-2"><Plane size={14} /> Save &amp; Log Mission</span> : undefined}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Input
            label="Job Title"
            value={editingWo.title || ''}
            onChange={(e) => setEditingWo((p) => ({ ...p, title: e.target.value }))}
            className="md:col-span-2"
          />
          <Input
            label="Customer"
            value={editingWo.customer || ''}
            onChange={(e) => setEditingWo((p) => ({ ...p, customer: e.target.value }))}
          />
          <Input
            label="Date"
            type="date"
            value={editingWo.date || ''}
            onChange={(e) => setEditingWo((p) => ({ ...p, date: e.target.value }))}
          />
          <Input
            label="Spray Window Start"
            type="date"
            value={editingWo.sprayWindowStart || ''}
            onChange={(e) => setEditingWo((p) => ({ ...p, sprayWindowStart: e.target.value }))}
          />
          <Input
            label="Spray Window End"
            type="date"
            value={editingWo.sprayWindowEnd || ''}
            onChange={(e) => setEditingWo((p) => ({ ...p, sprayWindowEnd: e.target.value }))}
          />
          <div className="md:col-span-2 space-y-4">
            {(() => {
              const editFields = Array.isArray(editingWo.fields) && editingWo.fields.length > 0 ? editingWo.fields : normalizeFieldsForEdit(editingWo);
              return (
                <>
                  {editFields.length > 1 && (
                    <div className="px-4 py-2 bg-[#9cd33b]/10 border border-[#9cd33b]/20 rounded-xl text-[10px] font-black uppercase tracking-widest text-[#9cd33b]">
                      Total Acreage: {editFields.reduce((s, f) => s + (parseFloat(f.acres) || 0), 0).toFixed(2)} ac across {editFields.length} fields
                    </div>
                  )}
                  {editFields.map((field, idx) => (
                    <div key={field._fid || field.id || idx} className="bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4 min-w-0">
                      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                        <span className="text-[10px] font-black uppercase tracking-widest text-[#9cd33b]">Field {idx + 1}</span>
                        {editFields.length > 1 && (
                          <button type="button" onClick={() => removeEditField(idx)} className="text-red-400 hover:text-red-300 transition-colors p-1 rounded-lg hover:bg-red-500/10">
                            <X size={14} />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <Input
                          label="Field Name / Location"
                          value={field.name || ''}
                          onChange={(e) => updateEditField(idx, { name: e.target.value })}
                          placeholder={`Field ${idx + 1}`}
                        />
                        <Input
                          type="number"
                          label="Acreage"
                          value={field.acres || ''}
                          onChange={(e) => updateEditField(idx, { acres: e.target.value })}
                        />
                      </div>
                      <div className="space-y-2 min-w-0">
                        <label className={tw.label}>Products / Chemicals</label>
                        {(field.products && field.products.length > 0 ? field.products : ['']).map((productName, pIdx) => (
                          <div key={pIdx} className="flex gap-2 items-center">
                            <input
                              className={tw.input + ' flex-1'}
                              value={productName || ''}
                              placeholder="Product name"
                              onChange={(e) => {
                                const updated = [...(field.products && field.products.length ? field.products : [''])];
                                updated[pIdx] = e.target.value;
                                updateEditField(idx, { products: updated });
                              }}
                            />
                            {field.products && field.products.length > 1 && (
                              <button
                                type="button"
                                className="shrink-0 p-2 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-500/10 transition-colors"
                                onClick={() => {
                                  const updated = (field.products || []).filter((_, pi) => pi !== pIdx);
                                  updateEditField(idx, { products: updated.length > 0 ? updated : [''] });
                                }}
                              >
                                <X size={14} />
                              </button>
                            )}
                          </div>
                        ))}
                        <button
                          type="button"
                          className="mt-1 px-3 py-1.5 rounded-xl border border-[#9cd33b]/40 text-[#9cd33b] text-[9px] font-black uppercase tracking-widest bg-slate-900 hover:bg-slate-800 transition-colors"
                          onClick={() => updateEditField(idx, { products: [...(field.products && field.products.length ? field.products : ['']), ''] })}
                        >
                          + Add Product
                        </button>
                      </div>
                      <Input
                        label="App Rate"
                        type="number"
                        step="any"
                        value={field.appRate || ''}
                        onChange={(e) => updateEditField(idx, { appRate: e.target.value })}
                        rightElement={<span className="text-[9px] text-slate-500 font-black">GPA</span>}
                      />
                      <div className="pt-2 border-t border-slate-800/60 space-y-3">
                        <p className={tw.label}>Coordinates (Decimal)</p>
                        <div className="grid grid-cols-2 gap-3">
                          <Input
                            label="Latitude"
                            type="number"
                            step="any"
                            value={field.latDec || ''}
                            onChange={(e) => updateEditField(idx, { latDec: e.target.value, finalLat: e.target.value })}
                          />
                          <Input
                            label="Longitude"
                            type="number"
                            step="any"
                            value={field.lonDec || ''}
                            onChange={(e) => updateEditField(idx, { lonDec: e.target.value, finalLon: e.target.value })}
                          />
                        </div>
                      </div>
                      <div className="flex flex-col sm:flex-row gap-3">
                        <a
                          href="https://earth.google.com/web/"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex-1 px-4 py-3 rounded-2xl bg-blue-500/10 text-blue-400 border border-blue-500/30 text-[10px] font-black uppercase tracking-widest flex justify-center items-center gap-2 hover:bg-blue-500/20 transition-colors no-underline"
                        >
                          <Globe size={14} />
                          Google Earth
                        </a>
                        <button
                          type="button"
                          onClick={() => setActiveMapFieldIdx(idx)}
                          className="flex-1 px-4 py-3 rounded-2xl bg-[#9cd33b]/10 text-[#9cd33b] border border-[#9cd33b]/30 text-[10px] font-black uppercase tracking-widest flex justify-center items-center gap-2 hover:bg-[#9cd33b]/20 transition-colors"
                        >
                          <MapPin size={14} />
                          Draw on Map
                        </button>
                        <button
                          type="button"
                          onClick={() => kmlRefs.current[idx]?.click()}
                          className="flex-1 px-4 py-3 rounded-2xl bg-slate-900 border border-slate-800 text-slate-200 font-black uppercase tracking-widest text-[10px] truncate"
                        >
                          {field.kmlFileName || 'Attach KML'}
                        </button>
                        {field.kmlFileName && (
                          <Button variant="danger" className="shrink-0 py-2 px-3" onClick={() => updateEditField(idx, { kmlData: null, kmlFileName: '' })}>
                            <X size={14} />
                          </Button>
                        )}
                        <input
                          ref={(el) => { kmlRefs.current[idx] = el; }}
                          type="file"
                          accept=".kml"
                          className="hidden"
                          onChange={(e) => handleEditKml(idx, e)}
                        />
                      </div>
                      <FieldMapper
                        open={activeMapFieldIdx === idx}
                        onClose={() => setActiveMapFieldIdx(null)}
                        initialLat={field.latDec || defaultLat}
                        initialLon={field.lonDec || defaultLon}
                        initialKml={field.kmlData}
                        workOrders={workOrders}
                        onApply={(data) => {
                          updateEditField(idx, {
                            kmlData: data.kmlData,
                            kmlFileName: data.kmlFileName,
                            latDec: data.finalLat,
                            lonDec: data.finalLon,
                            finalLat: data.finalLat,
                            finalLon: data.finalLon,
                            acres: String(data.acres),
                          });
                          setActiveMapFieldIdx(null);
                          notify && notify(`Field ${idx + 1} boundary applied — ${data.acres} acres`, 'success');
                        }}
                      />
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={addEditField}
                    className="w-full py-3 rounded-2xl border border-dashed border-[#9cd33b]/40 text-[#9cd33b] text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-[#9cd33b]/5 transition-colors"
                  >
                    <Plus size={14} />
                    Add Another Field
                  </button>
                </>
              );
            })()}
          </div>
          {isManager && (
            <div className="space-y-2 min-w-0 group md:col-span-2">
              <label className={tw.label + ' flex items-center gap-1.5'}><User size={10} className="shrink-0" /> Assign Pilot</label>
              <select
                className={`${tw.input} font-bold`}
                value={editingWo.assignedPilot || ''}
                onChange={(e) => setEditingWo((p) => ({ ...p, assignedPilot: e.target.value }))}
              >
                <option value="">— Unassigned —</option>
                {(pilots.length > 0 ? pilots : teamMembers).map((m) => (
                  <option key={m.id} value={m.username || m.email}>
                    {getDisplayName(m)}{pilots.length === 0 ? ` (${m.role})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          <Select
            label="Status"
            value={editingWo.status || 'Pending Dispatch'}
            onChange={(e) => setEditingWo((p) => ({ ...p, status: e.target.value }))}
            className="md:col-span-2"
          >
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
          <Input
            label="Dispatcher Email"
            type="email"
            value={editingWo.dispatcherEmail || ''}
            onChange={(e) => setEditingWo((p) => ({ ...p, dispatcherEmail: e.target.value }))}
            className="md:col-span-2"
          />
          {editingWo.locationName !== undefined && (
            <Input
              label="Location"
              value={editingWo.locationName || ''}
              onChange={(e) => setEditingWo((p) => ({ ...p, locationName: e.target.value }))}
              className="md:col-span-2"
            />
          )}
        </div>
      </FormCard>
    );
  }

  // ── List view ──────────────────────────────────────────────────────────

  return (
    <div className="space-y-6 animate-fade-in min-w-0">
      {/* Header */}
      <div className="flex items-center gap-4">
        <div className="p-3 bg-gradient-to-br from-[#9cd33b]/20 to-[#9cd33b]/5 border border-[#9cd33b]/30 rounded-2xl text-[#9cd33b]">
          <Briefcase size={22} />
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="text-xl font-black uppercase tracking-tight text-slate-100">
            {isPilot ? 'My Assignments' : 'Work Order Archive'}
          </h2>
          <p className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest flex items-center gap-2">
            {workOrders.length} orders
            {isManager && unassignedCount > 0 && (
              <span className="px-2 py-0.5 bg-amber-500/20 text-amber-400 border border-amber-500/30 rounded-full">
                {unassignedCount} unassigned
              </span>
            )}
          </p>
        </div>
        {!isPilot && onLogMission && (
          <div className="flex gap-2 shrink-0">
            <button
              type="button"
              onClick={() => { setCatchUpMode((enabled) => !enabled); setCatchUpSelectedIds([]); setMergeMode(false); }}
              className={`px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border transition-all ${catchUpMode ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]' : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-600'}`}
            >
              {catchUpMode ? 'Cancel Catch-Up' : 'Bulk Log Catch-Up'}
            </button>
            <button
              type="button"
              onClick={() => { setMergeMode((enabled) => !enabled); setMergeSelectedIds([]); setCatchUpMode(false); }}
              className={`px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border transition-all ${mergeMode ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]' : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-600'}`}
            >
              {mergeMode ? 'Cancel Merge' : 'Merge Fields'}
            </button>
          </div>
        )}
      </div>

      {catchUpMode && (
        <div className="flex items-center justify-between gap-3 bg-slate-900 border border-[#9cd33b]/30 rounded-2xl px-4 py-3">
          <p className="text-[9px] text-slate-400 font-bold uppercase tracking-widest">
            Select Pending Dispatch or Scheduled orders. Each one opens the complete mission form, then the next selected order opens after you save.
          </p>
          <button type="button" onClick={startCatchUpLogging} disabled={catchUpSelectedIds.length === 0} className="shrink-0 flex items-center gap-2 px-4 py-2 rounded-xl bg-[#9cd33b] text-[#020617] font-black uppercase text-[9px] tracking-widest hover:bg-[#8ac22a] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            <Plane size={12} /> Start {catchUpSelectedIds.length} Complete Log{catchUpSelectedIds.length === 1 ? '' : 's'}
          </button>
        </div>
      )}

      {mergeMode && (
        <div className="flex items-center justify-between gap-3 bg-slate-900 border border-[#9cd33b]/30 rounded-2xl px-4 py-3">
          <p className="text-[9px] text-slate-400 font-bold uppercase tracking-widest">
            Select two or more work orders that were done at the same time to log them together — they stay as separate work orders in the archive.
          </p>
          <button
            type="button"
            onClick={handleMergeAndLog}
            disabled={mergeSelectedIds.length < 2}
            className="shrink-0 flex items-center gap-2 px-4 py-2 rounded-xl bg-[#9cd33b] text-[#020617] font-black uppercase text-[9px] tracking-widest hover:bg-[#8ac22a] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Plane size={12} /> Log {mergeSelectedIds.length || ''} Selected Together
          </button>
        </div>
      )}

      {/* Status filter pills */}
      <div className="flex flex-wrap gap-2">
        {['All', ...STATUSES].map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilterStatus(s)}
            className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border transition-all ${
              filterStatus === s
                ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]'
                : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-600'
            }`}
          >
            {s} <span className="ml-1 opacity-70">({counts[s] ?? 0})</span>
          </button>
        ))}
      </div>

      {/* Search */}
      <div className="relative">
        <Search size={14} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" />
        <input
          type="text"
          placeholder="Search job, customer, dispatcher, or pilot..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full bg-slate-900 border border-slate-800 pl-10 pr-4 py-3 rounded-2xl text-sm text-slate-200 outline-none focus:border-[#9cd33b]/60 placeholder:text-slate-600"
        />
      </div>

      {/* Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-[2.5rem] overflow-hidden shadow-xl">
        <div className="hidden md:grid grid-cols-[2fr_1.5fr_1fr_1fr_1.5fr_1.5fr_auto] gap-3 px-6 py-3 border-b border-slate-800 bg-slate-950/50">
          {[
            { label: 'Job', field: 'title' },
            { label: 'Customer', field: 'customer' },
            { label: 'Date', field: 'date' },
            { label: 'Acres', field: 'acres' },
            { label: 'Pilot', field: 'pilot' },
            { label: 'Status', field: 'status' },
          ].map(({ label, field }) => (
            <button key={field} type="button" onClick={() => toggleSort(field)}
              className="text-[9px] font-black uppercase tracking-widest text-slate-500 hover:text-slate-300 text-left transition-colors">
              {label}<SortIcon field={field} />
            </button>
          ))}
          <div className="text-[9px] font-black uppercase tracking-widest text-slate-500">Actions</div>
        </div>

        <div className="divide-y divide-slate-800/50">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-slate-600">
              <Briefcase size={36} className="mb-4 opacity-30" />
              <p className="text-[10px] font-black uppercase tracking-widest">No work orders found</p>
            </div>
          ) : (
            filtered.map((wo) => {
              const productList = Array.isArray(wo.products)
                ? wo.products.filter(Boolean).join(', ')
                : (wo.chemical || '');
              const hasMap = (Array.isArray(wo.fields) && wo.fields.some((f) => f.kmlData || (f.latDec && f.lonDec) || (f.finalLat && f.finalLon))) ||
                wo.kmlData || (wo.finalLat && wo.finalLon) || (wo.latDec && wo.lonDec);
              const navLat = wo.accessLat || wo.finalLat || wo.latDec
                || (Array.isArray(wo.fields) && wo.fields[0]?.finalLat)
                || (Array.isArray(wo.fields) && wo.fields[0]?.latDec);
              const navLon = wo.accessLon || wo.finalLon || wo.lonDec
                || (Array.isArray(wo.fields) && wo.fields[0]?.finalLon)
                || (Array.isArray(wo.fields) && wo.fields[0]?.lonDec);
              const nextStatus = NEXT_STATUS[wo.status];
              const isUnassigned = isManager && !wo.assignedPilot && wo.status !== 'Completed';
              return (
                <div key={wo.id} className={`grid grid-cols-1 md:grid-cols-[2fr_1.5fr_1fr_1fr_1.5fr_1.5fr_auto] gap-3 px-4 md:px-6 py-4 hover:bg-slate-800/30 transition-colors items-center ${isUnassigned ? 'border-l-2 border-amber-500/50' : ''}`}>
                  {/* Job */}
                  <div className="min-w-0 flex items-start gap-2">
                    {mergeMode && wo.status !== 'Completed' && (
                      <input
                        type="checkbox"
                        checked={mergeSelectedIds.includes(wo.id)}
                        onChange={() => toggleMergeSelection(wo.id)}
                        className="mt-1 shrink-0"
                      />
                    )}
                    {catchUpMode && ['Pending Dispatch', 'Scheduled'].includes(wo.status) && (
                      <input
                        type="checkbox"
                        checked={catchUpSelectedIds.includes(wo.id)}
                        onChange={() => toggleCatchUpSelection(wo.id)}
                        className="mt-1 shrink-0 accent-[#9cd33b]"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-black text-slate-200 uppercase truncate">{wo.title || wo.customer || 'Untitled'}</p>
                      {productList && <p className="text-[9px] text-slate-500 font-mono truncate mt-0.5">{productList}</p>}
                      {wo.createdBy && <p className="text-[9px] text-slate-600 truncate">By: {wo.createdBy}</p>}
                      <NotamCoverageBadge job={wo} notams={notams} tzOffset={tzOffset} />
                      {Array.isArray(wo.fields) && wo.fields.length > 1 && (
                        <p className="text-[9px] text-[#9cd33b]/70 font-mono mt-0.5">{wo.fields.length} fields · {Number(wo.acres || 0).toFixed(1)} AC total</p>
                      )}
                      {(wo.sprayWindowStart || wo.sprayWindowEnd) && (
                        <p className="flex items-center gap-1 text-[9px] text-sky-400/80 font-mono mt-0.5">
                          <Calendar size={8} className="shrink-0" />
                          {wo.sprayWindowStart || '?'} → {wo.sprayWindowEnd || '?'}
                        </p>
                      )}
                    </div>
                  </div>
                  {/* Customer */}
                  <p className="text-xs text-slate-400 font-bold truncate hidden md:block">{wo.customer || '—'}</p>
                  {/* Date */}
                  <p className="text-xs text-slate-400 font-mono hidden md:block">{wo.date || '—'}</p>
                  {/* Acres */}
                  <p className="text-xs text-slate-400 font-mono hidden md:block">{wo.acres ? `${Number(wo.acres).toFixed(2)} AC` : '—'}</p>
                  {/* Pilot */}
                  <div className="hidden md:flex items-center gap-1 min-w-0 relative">
                    {wo.assignedPilot ? (
                      <span className="flex items-center gap-1 text-[9px] text-[#9cd33b] font-bold uppercase truncate">
                        <User size={9} />{wo.assignedPilot}
                        {isManager && (
                          <button
                            type="button"
                            title="Reassign"
                            onClick={() => { setAssigningId(wo.id); setAssignPickValue(wo.assignedPilot || ''); }}
                            className="ml-0.5 p-0.5 rounded text-slate-500 hover:text-amber-400 transition-colors"
                          >
                            <Pencil size={9} />
                          </button>
                        )}
                      </span>
                    ) : (
                      isManager ? (
                        <button
                          type="button"
                          onClick={() => { setAssigningId(wo.id); setAssignPickValue(''); }}
                          className="flex items-center gap-1 text-[9px] font-black uppercase text-amber-400 hover:text-amber-300 hover:bg-amber-500/10 px-2 py-1 rounded-lg border border-amber-500/30 transition-all"
                        >
                          <User size={10} /> Assign
                        </button>
                      ) : (
                        <span className="text-[9px] text-slate-600 font-bold uppercase">&mdash;</span>
                      )
                    )}
                    {/* Inline pilot picker popover */}
                    {isManager && assigningId === wo.id && (
                      <div className="absolute top-full left-0 mt-1 z-50 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-3 min-w-[180px] animate-fade-in">
                        <p className="text-[8px] font-black uppercase tracking-widest text-slate-500 mb-2">Assign Pilot</p>
                        <select
                          autoFocus
                          className="w-full bg-slate-800 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-[#9cd33b]/60 mb-2"
                          value={assignPickValue}
                          onChange={(e) => setAssignPickValue(e.target.value)}
                        >
                          <option value="">&mdash; Unassigned &mdash;</option>
                          {(pilots.length > 0 ? pilots : teamMembers).map((m) => (
                            <option key={m.id} value={m.username || m.email}>{getDisplayName(m)}</option>
                          ))}
                        </select>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleAssignPilot(wo.id, assignPickValue)}
                            className="flex-1 px-2.5 py-1.5 rounded-lg bg-[#9cd33b] text-[#020617] text-[9px] font-black uppercase tracking-widest hover:bg-[#8ac22a] transition-colors"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => { setAssigningId(null); setAssignPickValue(''); }}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-400 text-[9px] font-black uppercase tracking-widest hover:bg-slate-700 transition-colors"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {/* Status + advance button */}
                  <div className="flex items-center gap-1.5">
                    <select
                      value={wo.status || 'Pending Dispatch'}
                      onChange={(e) => handleStatusChange(wo.id, e.target.value)}
                      disabled={isPilot}
                      className={`text-[9px] font-black uppercase tracking-widest px-2.5 py-1.5 rounded-lg border cursor-pointer outline-none bg-transparent ${statusColor(wo.status)} ${isPilot ? 'cursor-default pointer-events-none' : ''}`}
                    >
                      {STATUSES.map((s) => (
                        <option key={s} value={s} className="bg-slate-900 text-slate-200 normal-case">{s}</option>
                      ))}
                    </select>
                    {isManager && nextStatus && (
                      <button
                        type="button"
                        onClick={() => handleAdvanceStatus(wo)}
                        title={`→ ${nextStatus}`}
                        className="p-1.5 rounded-lg bg-[#9cd33b]/10 text-[#9cd33b] hover:bg-[#9cd33b]/25 transition-colors shrink-0"
                      >
                        <ChevronRight size={12} />
                      </button>
                    )}
                  </div>
                  {/* Mobile info */}
                  <div className="md:hidden col-span-1 flex flex-wrap gap-2 text-[9px] text-slate-500 font-mono">
                    {wo.customer && <span>{wo.customer}</span>}
                    {wo.date && <span>· {wo.date}</span>}
                    {wo.acres && <span>· {Number(wo.acres).toFixed(2)} AC</span>}
                    {wo.assignedPilot && <span className="text-[#9cd33b]">· {wo.assignedPilot}</span>}
                    {(wo.sprayWindowStart || wo.sprayWindowEnd) && (
                      <span className="text-sky-400/80">· {wo.sprayWindowStart || '?'} → {wo.sprayWindowEnd || '?'}</span>
                    )}
                  </div>
                  {/* Actions */}
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setViewDetailWo(wo)}
                      title="View Details"
                      className="p-2 rounded-lg text-slate-500 hover:text-[#9cd33b] hover:bg-[#9cd33b]/10 transition-colors"
                    >
                      <Eye size={13} />
                    </button>
                    {navLat && navLon && !isDispatcher && (
                      <a
                        href={`https://www.google.com/maps/dir/?api=1&destination=${navLat},${navLon}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Get Directions"
                        className="p-2 rounded-lg text-sky-400 hover:bg-sky-500/10 transition-colors no-underline flex items-center"
                      >
                        <Navigation size={13} />
                      </a>
                    )}
                    {hasMap && !isDispatcher && (
                      <button
                        type="button"
                        onClick={() => { setMapWo(wo); setMapFieldIdx(0); }}
                        title="View Map"
                        className="p-2 rounded-lg text-blue-400 hover:bg-blue-500/10 transition-colors"
                      >
                        <MapPin size={13} />
                      </button>
                    )}
                    {onLogMission && (
                      <button
                        type="button"
                        onClick={() => onLogMission(wo)}
                        title="Log Mission"
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#9cd33b]/10 text-[#9cd33b] hover:bg-[#9cd33b]/20 transition-colors text-[9px] font-black uppercase tracking-widest"
                      >
                        <Plane size={11} /> Log
                      </button>
                    )}
                    {onLogFields && hasMultipleFieldBoundaries(wo) && (
                      <button
                        type="button"
                        onClick={() => onLogFields(wo)}
                        title="Log each field separately"
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-500/10 text-blue-400 hover:bg-blue-500/20 transition-colors text-[9px] font-black uppercase tracking-widest"
                      >
                        <MapPin size={11} /> Fields
                      </button>
                    )}
                    {!isPilot && (
                      <button
                        type="button"
                        onClick={() => {
                          setMapWo(null);
                          // Autofill dispatcherEmail from teamMembers if missing
                          const creator = wo.createdBy
                            ? teamMembers.find((m) => m.username === wo.createdBy || m.email === wo.createdBy)
                            : null;
                          setEditingWo({
                            ...wo,
                            dispatcherEmail: wo.dispatcherEmail || creator?.email || '',
                            fields: normalizeFieldsForEdit(wo),
                          });
                        }}
                        title="Edit"
                        className="p-2 rounded-lg text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-colors"
                      >
                        <Pencil size={13} />
                      </button>
                    )}
                    {isManager && (
                      <button
                        type="button"
                        onClick={() => handleDelete(wo.id)}
                        title="Delete"
                        className="p-2 rounded-lg text-slate-600 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Detail view modal */}
      {viewDetailWo && (
        <WorkOrderViewModal
          job={viewDetailWo}
          onClose={() => setViewDetailWo(null)}
          onEdit={!isPilot ? () => {
            setViewDetailWo(null);
            const creator = viewDetailWo.createdBy
              ? teamMembers.find((m) => m.username === viewDetailWo.createdBy || m.email === viewDetailWo.createdBy)
              : null;
            setEditingWo({ ...viewDetailWo, dispatcherEmail: viewDetailWo.dispatcherEmail || creator?.email || '', fields: normalizeFieldsForEdit(viewDetailWo) });
          } : undefined}
        />
      )}

      {/* Map viewer modal */}
      {mapWo && createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 rounded-[2.5rem] shadow-2xl w-full max-w-3xl flex flex-col animate-fade-in" style={{ maxHeight: '90vh' }}>
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-500/10 rounded-xl text-blue-400"><MapPin size={16} /></div>
                <div>
                  <h3 className="text-sm font-black uppercase tracking-tight text-slate-100">{mapWo.title || mapWo.customer}</h3>
                  <p className="text-[9px] text-slate-500 uppercase tracking-widest">{viewableFields.length} field{viewableFields.length !== 1 ? 's' : ''} with boundaries</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {(() => {
                  const f = viewableFields[mapFieldIdx];
                  const lat = mapWo?.accessLat || f?.finalLat || f?.latDec || mapWo?.finalLat || mapWo?.latDec;
                  const lon = mapWo?.accessLon || f?.finalLon || f?.lonDec || mapWo?.finalLon || mapWo?.lonDec;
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
                <button type="button" onClick={() => setMapWo(null)} className="p-2 rounded-xl text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-colors"><X size={16} /></button>
              </div>
            </div>
            {viewableFields.length > 1 && (
              <div className="flex gap-2 px-6 pt-4 shrink-0 flex-wrap">
                {viewableFields.map((f, i) => (
                  <button
                    key={f._fid || i}
                    type="button"
                    onClick={() => setMapFieldIdx(i)}
                    className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border transition-all ${mapFieldIdx === i ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]' : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-600'}`}
                  >
                    {f.name || `Field ${i + 1}`}
                  </button>
                ))}
              </div>
            )}
            <div className="flex-1 overflow-hidden p-4 min-h-[400px]">
              {viewableFields.length > 0 ? (
                <LeafletFieldEmbed field={viewableFields[mapFieldIdx]} />
              ) : (
                <div className="flex items-center justify-center h-full text-slate-600 text-[10px] font-black uppercase tracking-widest">
                  No boundary data available
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default WorkOrdersTab;
