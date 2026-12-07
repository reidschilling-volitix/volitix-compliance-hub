import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, Layers } from 'lucide-react';
import { Card, Button } from './ui/components';
import {
  MAX_BUBBLE_NM, DEFAULT_PRE_MIN, DEFAULT_POST_MIN,
  planBubblesFromRoutes, getJobCoverage, toFaaDms, formatFaaUtc, formatReadableUtc, buildBubbleScript,
} from '../utils/notamPlanner';
import { UOA_URL, BOOKMARKLET_HREF, DEFAULT_WXBRIEF_COA, buildUoaFields, buildBookmarkletPayload } from '../utils/uoaForm';
import { getFilingWindow, FILING_LABELS } from '../utils/notamAgenda';

const inputCls = 'w-full bg-slate-950/50 border border-slate-800 p-3 rounded-xl text-xs text-slate-200 outline-none focus:border-[#9cd33b]/60';
const labelCls = 'text-[9px] text-slate-400 font-black uppercase tracking-widest block mb-1';

const copyText = async (text) => {
  try { await navigator.clipboard.writeText(text); return true; } catch (_) { return false; }
};

const FilePanel = ({ notam, company, exemptionNo, onPatch, onDelete, notify, workOrders }) => {
  const [confirmation, setConfirmation] = useState(notam.notamNumber || '');
  const start = notam.windowStartUtc ? new Date(notam.windowStartUtc) : null;
  const end = notam.windowEndUtc ? new Date(notam.windowEndUtc) : null;

  const script = (number, s = start, e = end) => buildBubbleScript({
    notamNumber: number, companyName: company?.name, exemptionNo,
    lat: notam.centerLat, lon: notam.centerLon, radiusNm: notam.radius, startUtc: s, endUtc: e,
  });

  const copy = async (label, text) => {
    notify(await copyText(text) ? `${label} copied: ${text}` : 'Copy failed. Select the text manually.', 'success');
  };

  const aircraftIds = useMemo(() => {
    if (Array.isArray(notam.aircraft) && notam.aircraft.length > 0) return notam.aircraft;
    const ids = (workOrders || []).filter((w) => (notam.workOrderIds || []).includes(w.id)).flatMap((w) => w.selectedAircraft || []);
    return [...new Set(ids)];
  }, [notam, workOrders]);
  const [coaId, setCoaId] = useState(() => { try { return localStorage.getItem('sprayops.wxbriefCoa') || ''; } catch (_) { return ''; } });
  const updateCoa = (v) => { setCoaId(v); try { localStorage.setItem('sprayops.wxbriefCoa', v.trim()); } catch (_) { /* storage unavailable */ } };
  const uoa = buildUoaFields(notam, aircraftIds, company, coaId.trim() || DEFAULT_WXBRIEF_COA);
  const bookmarkletRef = useRef(null);
  useEffect(() => { bookmarkletRef.current?.setAttribute('href', BOOKMARKLET_HREF); }, []);

  const rows = [
    ['Aircraft ID', uoa.aircraft ? `${uoa.aircraft}${uoa.aircraftAll !== uoa.aircraft ? ` (all: ${uoa.aircraftAll})` : ''}` : 'Select aircraft in Smart Route', uoa.aircraft],
    ['Altitude', `AGL, lower ${uoa.lower} ft, upper ${uoa.upper} ft`, null],
    ['Center Point (decimal)', uoa.centerDecimal, uoa.centerDecimal],
    ['Center Point (space-sep)', uoa.centerDecimalSpace, uoa.centerDecimalSpace],
    ['Center Point (DMS)', uoa.centerDms, uoa.centerDms],
    ['Center Point (wxbrief)', uoa.centerWxbrief, uoa.centerWxbrief],
    ['Radius (nm)', uoa.radius, uoa.radius],
    ['COA Identifier', uoa.coa, uoa.coa],
    ['Start Date', uoa.startDate, uoa.startDate],
    ['Start Time (HHMM)', `${uoa.startTime} ${uoa.tz}`, uoa.startTime],
    ['End Date', uoa.endDate, uoa.endDate],
    ['End Time (HHMM)', `${uoa.endTime} ${uoa.tz}`, uoa.endTime],
    ['Additional Info', uoa.additional, uoa.additional],
  ];

  const extend = () => {
    const newEnd = new Date(end.getTime() + 24 * 3600000);
    onPatch(notam.id, { windowEndUtc: newEnd.toISOString(), duration: String((parseFloat(notam.duration) || 0) + 24), script: script(notam.notamNumber, start, newEnd) });
    notify('Window extended 24 hours. Re-file or amend with Flight Service.', 'info');
  };

  return (
    <div className="bg-slate-950 border border-slate-800 rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <span className="text-xs font-black uppercase text-slate-200">{notam.notamNumber || 'Draft'} · {notam.status}</span>
        <a href={UOA_URL} target="_blank" rel="noopener noreferrer" className="text-[10px] font-black uppercase text-blue-400 hover:text-blue-300 flex items-center gap-1">Open UOA form <ExternalLink size={11} /></a>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
        <p className="text-[10px] font-black uppercase tracking-widest text-[#9cd33b]">Auto-fill the 1800wxbrief UOA form</p>
        <ol className="text-[10px] text-slate-400 list-decimal pl-4 space-y-1">
          <li>Once: drag <a ref={bookmarkletRef} onClick={(e) => e.preventDefault()} className="px-2 py-0.5 rounded bg-[#9cd33b] text-[#020617] font-black cursor-grab no-underline">SprayOps Fill</a> to your bookmarks bar, or copy its code with the button below and save it as a bookmark URL.</li>
          <li>Click Copy for form here, then open the UOA form while signed in.</li>
          <li>Click the SprayOps Fill bookmark, review every field (especially Center Point and COA Identifier), then press Submit yourself.</li>
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-[10px] font-black uppercase text-slate-400" htmlFor={`coa-${notam.id}`}>wxbrief COA Identifier</label>
          <input id={`coa-${notam.id}`} value={coaId} onChange={(e) => updateCoa(e.target.value)} placeholder={DEFAULT_WXBRIEF_COA} className="flex-1 min-w-[200px] bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200" />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={async () => notify(await copyText(buildBookmarkletPayload(uoa)) ? 'Form data copied. Open the UOA form and click SprayOps Fill.' : 'Copy failed.', 'success')}><Copy size={12} /> Copy for form</Button>
          <Button type="button" variant="secondary" onClick={async () => notify(await copyText(BOOKMARKLET_HREF) ? 'Bookmark code copied. Paste it as the URL of a new bookmark.' : 'Copy failed.', 'info')}>Copy bookmark code</Button>
        </div>
        <p className="text-[9px] text-slate-500">The fill bookmark auto-fills: coordinates (DDMMSS.SN format), radius, COA Identifier from your company settings, aircraft, times, and altitudes. Your login is never sent to SprayOps.</p>
      </div>

      <div className="space-y-1">
        {rows.map(([label, value, copyText2]) => (
          <div key={label} className="flex items-center justify-between gap-3 bg-slate-900/60 border border-slate-800 rounded-lg px-3 py-2">
            <span className="text-[9px] font-black uppercase tracking-widest text-slate-500 shrink-0">{label}</span>
            <span className="font-mono text-[11px] text-[#9cd33b] truncate">{value}</span>
            {copyText2 && (
              <button type="button" onClick={() => copy(label, copyText2)} className="text-slate-400 hover:text-[#9cd33b] shrink-0" title="Copy"><Copy size={12} /></button>
            )}
          </div>
        ))}
      </div>
      <p className="text-[10px] text-slate-500">Times above are in your browser's timezone ({uoa.tz}), matching the form's default. UTC: {formatFaaUtc(start)} to {formatFaaUtc(end)} ({formatReadableUtc(start)} to {formatReadableUtc(end)}).</p>
      {notam.status !== 'Cancelled' && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[180px]"><label className={labelCls}>FAA confirmation / NOTAM number</label><input className={inputCls} value={confirmation} onChange={(e) => setConfirmation(e.target.value)} /></div>
          <Button type="button" disabled={!confirmation.trim()} onClick={() => { onPatch(notam.id, { notamNumber: confirmation.trim(), status: 'Filed', script: script(confirmation.trim()) }); notify('NOTAM marked as filed.', 'success'); }}>Mark filed</Button>
          <Button type="button" variant="secondary" onClick={extend}>Extend 24h</Button>
          <Button type="button" variant="secondary" onClick={() => { if (window.confirm('Mark this NOTAM as cancelled? Remember to cancel it with Flight Service too.')) onPatch(notam.id, { status: 'Cancelled' }); }}>Cancel</Button>
        </div>
      )}
      <div className="flex justify-end">
        <button type="button" onClick={() => { if (window.confirm('Delete this NOTAM entry? Use this for duplicates or NOTAMs you never filed. This cannot be undone.')) onDelete?.('notam_logs', notam.id); }} className="text-[10px] font-black uppercase text-red-400 hover:text-red-300">Delete NOTAM</button>
      </div>
    </div>
  );
};

const NotamPlanner = ({ workOrders, notams, company, exemptionNo, onCreateBubble, onPatch, onDelete, notify }) => {
  const tz = company?.timezone ?? -6;
  const [planDate, setPlanDate] = useState(new Date(Date.now() + 86400000).toLocaleDateString('en-CA'));
  const [preMin, setPreMin] = useState(String(DEFAULT_PRE_MIN));
  const [postMin, setPostMin] = useState(String(DEFAULT_POST_MIN));
  const [radii, setRadii] = useState({});
  const [openId, setOpenId] = useState(null);

  const pre = Math.max(0, parseInt(preMin, 10) || 0);
  const post = Math.max(0, parseInt(postMin, 10) || 0);
  const { bubbles, unrouted } = useMemo(() => planBubblesFromRoutes(workOrders, planDate, pre, post), [workOrders, planDate, pre, post]);

  const coverageOf = (b) => b.jobs.map((j) => getJobCoverage(j, notams, tz).state);
  const bubbleNotams = [...notams.filter((n) => Array.isArray(n.workOrderIds) && n.workOrderIds.length > 0)]
    .sort((a, b) => String(b.windowStartUtc || '').localeCompare(String(a.windowStartUtc || '')));

  const radiusFor = (b) => Math.min(MAX_BUBBLE_NM, Math.max(0.1, parseFloat(radii[b.key]) || b.radiusNm));

  const createOne = (b) => {
    const radius = radiusFor(b);
    return onCreateBubble({
      date: new Date().toLocaleDateString('en-CA'),
      notamNumber: '',
      status: 'Draft',
      script: buildBubbleScript({ companyName: company?.name, exemptionNo, lat: b.lat, lon: b.lon, radiusNm: radius, startUtc: b.startUtc, endUtc: b.endUtc }),
      localStartTime: '',
      duration: String(Math.round(((b.endUtc - b.startUtc) / 3600000) * 10) / 10),
      radius: String(radius),
      coordType: 'Decimal',
      latDec: Math.abs(b.lat).toFixed(6),
      lonDec: Math.abs(b.lon).toFixed(6),
      latDecDir: b.lat >= 0 ? 'N' : 'S',
      lonDecDir: b.lon >= 0 ? 'E' : 'W',
      centerLat: b.lat,
      centerLon: b.lon,
      windowStartUtc: b.startUtc.toISOString(),
      windowEndUtc: b.endUtc.toISOString(),
      workOrderIds: b.jobs.map((j) => j.id),
      aircraft: [...new Set(b.jobs.flatMap((j) => j.selectedAircraft || []))],
    });
  };

  const pending = bubbles.filter((b) => coverageOf(b).some((s) => s !== 'covered'));

  const createAll = () => {
    let last = null;
    pending.forEach((b) => { last = createOne(b); });
    if (last) setOpenId(last.id);
    notify(`${pending.length} NOTAM draft${pending.length === 1 ? '' : 's'} created. Open each under File this.`, 'success');
  };

  return (
    <Card className="!p-6 space-y-5 border-[#9cd33b]/20">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 text-[#9cd33b]"><Layers size={20} /><h3 className="text-sm font-black uppercase tracking-widest">NOTAMs from Smart Route</h3></div>
        <div className="flex flex-wrap items-end gap-3">
          <div><label className={labelCls}>Date</label><input type="date" className={inputCls} value={planDate} onChange={(e) => { setPlanDate(e.target.value); setRadii({}); }} /></div>
          <div><label className={labelCls}>Min before</label><input type="number" min="0" className={inputCls + ' !w-24'} value={preMin} onChange={(e) => setPreMin(e.target.value)} /></div>
          <div><label className={labelCls}>Min after</label><input type="number" min="0" className={inputCls + ' !w-24'} value={postMin} onChange={(e) => setPostMin(e.target.value)} /></div>
        </div>
      </div>
      <p className="text-[10px] text-slate-500">Bubbles of at most {MAX_BUBBLE_NM} NM radius, covering every crew's stops. Window runs from the earliest arrival minus {pre} min to the latest finish plus {post} min.</p>

      {bubbles.length === 0 && <p className="text-xs text-slate-500 font-bold uppercase tracking-widest">No routed jobs for this date. Generate crew routes in Smart Route first.</p>}

      {bubbles.map((b) => {
        const states = coverageOf(b);
        const covered = states.every((s) => s === 'covered');
        return (
          <div key={b.key} className="bg-slate-950 border border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="text-xs font-black uppercase text-[#9cd33b]">{b.label} · {b.jobs.length} job{b.jobs.length === 1 ? '' : 's'}{b.crews.length > 0 ? ` · Crew ${b.crews.join(', ')}` : ''}</span>
              <span className="text-[10px] font-mono text-slate-400">{toFaaDms(b.lat, false)} {toFaaDms(b.lon, true)}</span>
            </div>
            <p className="text-[10px] text-slate-500 truncate">{b.jobs.map((j) => j.title || j.customer || 'Untitled').join(' · ')}</p>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex items-end gap-3">
                <div><label className={labelCls}>Radius (NM, max {MAX_BUBBLE_NM})</label><input type="number" step="0.1" max={MAX_BUBBLE_NM} className={inputCls + ' !w-28'} value={radii[b.key] ?? String(b.radiusNm)} onChange={(e) => setRadii((r) => ({ ...r, [b.key]: e.target.value }))} /></div>
                <span className="text-[10px] font-mono text-slate-400 pb-3">{formatReadableUtc(b.startUtc)} to {formatReadableUtc(b.endUtc)}</span>
              </div>
              {covered
                ? <span className="text-[10px] font-black uppercase text-[#9cd33b] pb-3">Covered by NOTAM</span>
                : <Button type="button" onClick={() => { const n = createOne(b); setOpenId(n.id); notify('NOTAM draft created. Copy the details below to file it.', 'success'); }}>{states.includes('outside') ? 'Create updated NOTAM' : 'Create NOTAM'}</Button>}
            </div>
            {states.includes('outside') && <p className="text-[10px] text-amber-400 font-bold">Route changed since the last NOTAM: some stops fall outside its radius or window.</p>}
            {(() => {
              const fw = getFilingWindow(b.startUtc);
              const tone = fw.state === 'open' ? 'text-[#9cd33b]' : 'text-amber-400';
              return (
                <p className={`text-[10px] font-bold ${tone}`}>
                  {FILING_LABELS[fw.state]}. The COA asks for filing 24 to 72 hours before the operation{fw.state === 'early' ? `: opens ${fw.opensAt.toLocaleString()}` : fw.state === 'open' ? `: file by ${fw.deadline.toLocaleString()}` : '.'}
                </p>
              );
            })()}
          </div>
        );
      })}

      {pending.length > 1 && <Button type="button" onClick={createAll} className="w-full">Create all {pending.length} NOTAMs for {planDate}</Button>}
      {unrouted.length > 0 && <p className="text-[10px] text-amber-400 font-bold">Not routed yet: {unrouted.map((j) => j.title || j.customer || 'Untitled').join(', ')}</p>}

      {bubbleNotams.length > 0 && (
        <div className="space-y-3 pt-4 border-t border-slate-800">
          <h4 className="text-[10px] font-black uppercase tracking-widest text-slate-400">File this</h4>
          {bubbleNotams.map((n) => (
            <div key={n.id}>
              <button type="button" onClick={() => setOpenId(openId === n.id ? null : n.id)} className="w-full text-left text-[11px] font-black uppercase text-slate-200 bg-slate-900 border border-slate-800 rounded-xl px-4 py-3 flex justify-between">
                <span>{n.notamNumber || 'Draft'} · {n.radius} NM · {n.workOrderIds.length} job{n.workOrderIds.length === 1 ? '' : 's'} · {n.windowStartUtc ? formatReadableUtc(new Date(n.windowStartUtc)) : ''}</span>
                <span className="text-[#9cd33b]">{n.status}</span>
              </button>
              {openId === n.id && <div className="mt-2"><FilePanel notam={n} company={company} exemptionNo={exemptionNo} onPatch={onPatch} onDelete={onDelete} notify={notify} workOrders={workOrders} /></div>}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
};

export default NotamPlanner;
