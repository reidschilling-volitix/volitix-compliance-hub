import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, MapPin, User, Calendar, Layers } from 'lucide-react';
import L from 'leaflet';

/* ── Lightweight Leaflet embed — no FieldMapper dependency ── */
const parseKmlGroups = (kml) => {
  if (!kml || typeof kml !== 'string') return [];
  const matches = [...kml.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
  return matches.map((m) =>
    m[1].trim().split(/\s+/).map((pair) => {
      const [lonS, latS] = pair.split(',');
      const lat = parseFloat(latS); const lon = parseFloat(lonS);
      return (!isNaN(lat) && !isNaN(lon)) ? [lat, lon] : null;
    }).filter(Boolean)
  ).filter((g) => g.length >= 3);
};

const JobMapEmbed = ({ job }) => {
  const ref = useRef(null);
  const mapRef = useRef(null);

  useEffect(() => {
    if (!ref.current) return;
    if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; }
    const m = L.map(ref.current, { zoomControl: true, attributionControl: false });
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21 }).addTo(m);
    L.tileLayer('https://mt{s}.google.com/vt/lyrs=h&x={x}&y={y}&z={z}', { subdomains: '0123', maxZoom: 21, maxNativeZoom: 21, pane: 'overlayPane' }).addTo(m);
    mapRef.current = m;

    const allBounds = [];
    const fields = Array.isArray(job.fields) && job.fields.length > 0
      ? job.fields
      : [{ kmlData: job.kmlData, latDec: job.finalLat || job.latDec, lonDec: job.finalLon || job.lonDec }];

    fields.forEach((f) => {
      const groups = parseKmlGroups(f.kmlData);
      groups.forEach((pts) => {
        L.polygon(pts, { color: '#9cd33b', weight: 2, fillColor: '#9cd33b', fillOpacity: 0.2 }).addTo(m);
        pts.forEach((p) => allBounds.push(p));
      });
      const lat = parseFloat(f.finalLat || f.latDec);
      const lon = parseFloat(f.finalLon || f.lonDec);
      if (!isNaN(lat) && !isNaN(lon)) {
        L.circleMarker([lat, lon], { radius: 6, color: '#9cd33b', fillColor: '#9cd33b', fillOpacity: 0.9, weight: 2 }).addTo(m);
        if (!groups.length) allBounds.push([lat, lon]);
      }
    });

    if (allBounds.length > 0) m.fitBounds(allBounds, { padding: [40, 40], maxZoom: 17 });
    else m.setView([39.82, -98.57], 4);

    return () => { if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; } };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id]);

  return <div ref={ref} style={{ width: '100%', height: '260px' }} />;
};

/* ── Status badge colors ── */
const statusBadge = (status) => {
  switch (status) {
    case 'Pending Dispatch': return 'bg-slate-800/80 text-slate-300 border-slate-700';
    case 'Pending': return 'bg-slate-800/80 text-slate-300 border-slate-700';
    case 'Scheduled': return 'bg-[#9cd33b]/10 text-[#9cd33b] border-[#9cd33b]/20';
    case 'In Progress': return 'bg-blue-500/10 text-blue-400 border-blue-500/20';
    case 'Paused (Weather Hold)': return 'bg-amber-500/10 text-amber-400 border-amber-500/20';
    case 'Completed': return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
    default: return 'bg-slate-800/80 text-slate-300 border-slate-700';
  }
};

const Row = ({ label, value }) => {
  if (!value && value !== 0) return null;
  return (
    <div className="min-w-0">
      <p className="text-[9px] text-slate-500 font-black uppercase tracking-widest mb-0.5">{label}</p>
      <p className="text-sm text-slate-200 font-bold break-words">{value}</p>
    </div>
  );
};

/* ── Main export ── */
const WorkOrderViewModal = ({ job, onClose, onEdit }) => {
  if (!job) return null;

  const products = Array.isArray(job.products) && job.products.filter(Boolean).length
    ? job.products.filter(Boolean).join(', ')
    : (job.chemical || '');

  const fields = Array.isArray(job.fields) && job.fields.length > 0 ? job.fields : null;

  const hasMapData =
    job.kmlData ||
    (job.finalLat && job.finalLon) ||
    (job.latDec && job.lonDec) ||
    (fields && fields.some((f) => f.kmlData || (f.latDec && f.lonDec) || (f.finalLat && f.finalLon)));

  const navLat = job.accessLat || job.finalLat || job.latDec
    || (Array.isArray(job.fields) && job.fields[0]?.finalLat)
    || (Array.isArray(job.fields) && job.fields[0]?.latDec);
  const navLon = job.accessLon || job.finalLon || job.lonDec
    || (Array.isArray(job.fields) && job.fields[0]?.finalLon)
    || (Array.isArray(job.fields) && job.fields[0]?.lonDec);

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="bg-slate-900 border border-slate-700 rounded-[2.5rem] shadow-2xl w-full max-w-2xl flex flex-col animate-fade-in"
        style={{ maxHeight: '92vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-6 py-5 border-b border-slate-800 shrink-0 gap-4">
          <div className="min-w-0">
            <h3 className="text-sm font-black uppercase tracking-tight text-slate-100 truncate">{job.title || job.customer || 'Work Order'}</h3>
            <div className="flex items-center gap-2 mt-1.5 flex-wrap">
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest border ${statusBadge(job.status)}`}>
                {job.status || 'Unknown'}
              </span>
              {job.createdBy && (
                <span className="text-[9px] text-slate-500 font-mono flex items-center gap-1">
                  <User size={9} /> {job.createdBy}
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onEdit && (
              <button
                type="button"
                onClick={onEdit}
                className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-300 border border-slate-700 text-[9px] font-black uppercase tracking-widest hover:bg-slate-700 transition-colors"
              >
                Edit
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-colors"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Details */}
        <div className="px-6 py-5 space-y-5">
          {/* Key details grid */}
          <div className="grid grid-cols-2 gap-x-8 gap-y-4">
            <Row label="Customer" value={job.customer} />
            <Row label="Date" value={job.date} />
            {(job.sprayWindowStart || job.sprayWindowEnd) && (
              <Row label="Spray Window" value={`${job.sprayWindowStart || '?'} → ${job.sprayWindowEnd || '?'}`} />
            )}
            <Row label="Acres" value={job.acres ? `${Number(job.acres).toFixed(2)} AC` : null} />
            <Row label="App Rate" value={job.appRate ? `${job.appRate} GPA` : null} />
            {products && <Row label="Products / Chemical" value={products} />}
            {job.pesticideType && <Row label="Pesticide Type" value={job.pesticideType} />}
            {job.assignedPilot && (
              <div className="min-w-0">
                <p className="text-[9px] text-slate-500 font-black uppercase tracking-widest mb-0.5">Assigned Pilot</p>
                <p className="text-sm text-[#9cd33b] font-bold flex items-center gap-1.5">
                  <User size={12} /> {job.assignedPilot}
                </p>
              </div>
            )}
            {job.dispatcherEmail && <Row label="Dispatcher Email" value={job.dispatcherEmail} />}
          </div>

          {/* Multi-field list */}
          {fields && fields.length > 1 && (
            <div>
              <p className="text-[9px] text-slate-500 font-black uppercase tracking-widest mb-2 flex items-center gap-1.5">
                <Layers size={9} /> Fields ({fields.length})
              </p>
              <div className="space-y-1.5">
                {fields.map((f, i) => (
                  <div key={f._fid || i} className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 gap-2">
                    <span className="text-xs text-slate-300 font-bold truncate">{f.name || `Field ${i + 1}`}</span>
                    <div className="flex items-center gap-3 shrink-0 text-[9px] font-mono">
                      {f.acres && <span className="text-slate-500">{Number(f.acres).toFixed(2)} AC</span>}
                      {(f.kmlData || (f.latDec && f.lonDec)) && (
                        <span className="text-[#9cd33b]">Boundary ✓</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Location / Navigate row */}
          {(job.locationName || navLat) && (
            <div className="flex items-center gap-3 bg-slate-950 border border-slate-800 rounded-2xl px-4 py-3">
              <MapPin size={14} className="text-slate-500 shrink-0" />
              <div className="min-w-0 flex-1">
                {job.locationName && <p className="text-xs text-slate-300 font-bold truncate">{job.locationName}</p>}
                {navLat && navLon && <p className="text-[9px] text-slate-500 font-mono">{navLat}, {navLon}</p>}
              </div>
              {navLat && navLon && (
                <a
                  href={`https://www.google.com/maps/dir/?api=1&destination=${navLat},${navLon}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[9px] px-2.5 py-1 rounded-lg bg-sky-500/10 text-sky-400 border border-sky-500/30 font-black uppercase tracking-widest hover:bg-sky-500/20 transition-colors no-underline shrink-0"
                >
                  Navigate
                </a>
              )}
            </div>
          )}

          {/* Embedded map */}
          {hasMapData && (
            <div className="rounded-2xl overflow-hidden border border-slate-800">
              <div className="px-4 py-2 bg-slate-950 border-b border-slate-800 flex items-center gap-1.5">
                <MapPin size={10} className="text-slate-500" />
                <span className="text-[9px] text-slate-500 font-black uppercase tracking-widest">Field Boundary</span>
              </div>
              <JobMapEmbed job={job} />
            </div>
          )}

          {!hasMapData && (
            <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-2xl px-4 py-3">
              <MapPin size={13} className="text-slate-600 shrink-0" />
              <span className="text-[9px] text-slate-600 font-black uppercase tracking-widest">No field boundary attached</span>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default WorkOrderViewModal;
