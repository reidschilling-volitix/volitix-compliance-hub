import { toFaaDms } from './notamPlanner';
import { normalizeAircraftRegistration } from './flightLogBackfill';

export const UOA_URL = 'https://www.1800wxbrief.com/Website/uoa';
export const DEFAULT_WXBRIEF_COA = '2026-CSA-19194-44807';

const pad2 = (n) => String(n).padStart(2, '0');

// Format coordinates for wxbrief: DDMMSSN DDDMMSSW, whole seconds, no separator.
// Example: 381318N0901223W (38°13'18"N 090°12'23"W)
const formatWxbriefDms = (lat, lon) => {
  const formatDms = (decimal, isLon) => {
    const value = parseFloat(decimal);
    if (!Number.isFinite(value)) return '';
    const totalSec = Math.round(Math.abs(value) * 3600);
    const deg = Math.floor(totalSec / 3600);
    const min = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;
    const hemi = isLon ? (value < 0 ? 'W' : 'E') : (value < 0 ? 'S' : 'N');
    return `${String(deg).padStart(isLon ? 3 : 2, '0')}${String(min).padStart(2, '0')}${String(sec).padStart(2, '0')}${hemi}`;
  };
  return `${formatDms(lat, false)}${formatDms(lon, true)}`;
};

// FAA registration number first; falls back to the fleet ID with any "/None" suffix removed.
export const getDroneRegistration = (drone, fallbackId = '') =>
  String(drone?.regNo || '').trim().replace(/[^a-z0-9]/gi, '').toUpperCase()
  || normalizeAircraftRegistration(drone?.id || fallbackId);

// Browser-local date/time parts; the form defaults to the pilot's own timezone.
const localParts = (date) => {
  if (!date) return { date: '', time: '', tz: '' };
  const tz = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(date).find((p) => p.type === 'timeZoneName')?.value || '';
  return {
    date: `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}/${date.getFullYear()}`,
    time: `${pad2(date.getHours())}${pad2(date.getMinutes())}`,
    tz,
  };
};

// Values in the order the 1800wxbrief "UAS Operating Area (UOA) with NOTAM" form asks for them.
export const buildUoaFields = (notam, aircraftIds, company, exemptionNo = '') => {
  const start = localParts(notam.windowStartUtc ? new Date(notam.windowStartUtc) : null);
  const end = localParts(notam.windowEndUtc ? new Date(notam.windowEndUtc) : null);
  const lat = parseFloat(notam.centerLat);
  const lon = parseFloat(notam.centerLon);
  // The form's Aircraft ID box strips separators, so it gets one clean registration; the rest go in Additional Info.
  const regs = aircraftIds
    .map((id) => getDroneRegistration((company?.fleet || []).find((f) => f.id === id), id))
    .filter(Boolean);
  const partNote = `Part 137 aerial application${company?.name ? ` - ${company.name}` : ''}`;
  return {
    aircraft: regs[0] || '',
    aircraftAll: regs.join(', '),
    altType: 'AGL',
    lower: '0',
    upper: '200',
    centerDecimal: `${lat.toFixed(6)}, ${lon.toFixed(6)}`,
    centerDecimalSpace: `${lat.toFixed(6)} ${lon.toFixed(6)}`,
    centerDms: `${toFaaDms(lat, false)} ${toFaaDms(lon, true)}`,
    centerWxbrief: formatWxbriefDms(lat, lon),
    radius: String(notam.radius),
    coa: String(exemptionNo),
    startDate: start.date,
    startTime: start.time,
    endDate: end.date,
    endTime: end.time,
    tz: start.tz,
    // The COA asks for the number of UAS flying in the area.
    additional: regs.length > 0 ? `${partNote} - ${regs.length} UAS${regs.length > 1 ? `: ${regs.join(', ')}` : ''}` : partNote,
  };
};

export const buildBookmarkletPayload = (fields) => JSON.stringify({
  sprayops: 1,
  aircraft: fields.aircraft,
  altType: fields.altType,
  lower: fields.lower,
  upper: fields.upper,
  center: fields.centerWxbrief,
  radius: fields.radius,
  coa: fields.coa,
  startDate: fields.startDate,
  startTime: fields.startTime,
  endDate: fields.endDate,
  endTime: fields.endTime,
  tz: fields.tz,
  additional: fields.additional,
});

// Fills the form by matching label text, since the page's field ids aren't known; reports anything it couldn't fill.
const BOOKMARKLET_SRC = `(async()=>{
let d=null;
try{d=JSON.parse(await navigator.clipboard.readText())}catch(e){}
if(!d||!d.sprayops){try{d=JSON.parse(prompt('Paste the SprayOps form data'))}catch(e){}}
if(!d||!d.sprayops){alert('SprayOps data not found. Use Copy for form in SprayOps first.');return}
const vis=e=>e.offsetParent!==null||e.getClientRects().length>0;
const inputs=[...document.querySelectorAll('input,textarea,select')].filter(e=>e.type!=='hidden'&&e.type!=='radio'&&e.type!=='checkbox'&&vis(e));
const radios=[...document.querySelectorAll('input[type=radio]')];
const texts=[...document.querySelectorAll('a,label,span,td,div,b,u,p')].filter(x=>!x.children.length);
const after=(s,n)=>{const l=texts.find(x=>x.textContent.trim().toLowerCase().startsWith(s));if(!l)return null;const r=inputs.filter(i=>l.compareDocumentPosition(i)&4);return r[n||0]||null};
const set=(el,v)=>{if(!el||!v)return false;const p=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;el.focus();Object.getOwnPropertyDescriptor(p,'value').set.call(el,v);['input','keyup','change'].forEach(ev=>el.dispatchEvent(new Event(ev,{bubbles:true})));el.blur();return true};
const ok=[],bad=[];
const put=(n,el,v)=>(set(el,v)?ok:bad).push(n);
put('Aircraft ID',after('aircraft id'),d.aircraft);
const agl=radios.find(r=>(((r.nextSibling&&r.nextSibling.textContent)||(r.parentElement&&r.parentElement.textContent)||'').trim().toLowerCase().startsWith('agl')));
if(agl){agl.click();ok.push('AGL')}else bad.push('AGL');
await new Promise(r=>requestAnimationFrame(()=>setTimeout(r,60)));
const lowerEl = after('lower') || inputs.find(el=>{const t=(el.parentElement?.textContent||el.textContent||'').toLowerCase();return t.includes('lower')||t.includes('sfc')});
if(lowerEl&&(lowerEl.disabled||lowerEl.readOnly)){if(String(lowerEl.value).toUpperCase()==='SFC')ok.push('Lower (SFC)');else put('Lower',lowerEl,d.lower)}else put('Lower',lowerEl,'SFC');
put('Upper',after('upper'),d.upper);
put('Center Point',after('center point'),d.center);
put('Radius',after('radius'),d.radius);
const coaEl = after('coa identifier') || after('coa') || inputs.find(el=>{const p=el.parentElement?.textContent||'';return p.toLowerCase().includes('coa')});
put('COA Identifier',coaEl,d.coa);
put('Start date',after('start date',0),d.startDate);
put('Start time',after('start date',1),d.startTime);
put('End date',after('end date',0),d.endDate);
put('End time',after('end date',1),d.endTime);
[after('start date',2),after('end date',2)].forEach((s,i)=>{if(s&&s.tagName==='SELECT'){const o=[...s.options].find(x=>x.text.trim().toUpperCase()===String(d.tz).toUpperCase());if(o){set(s,o.value);ok.push(i?'End zone':'Start zone')}else bad.push(i?'End zone':'Start zone')}});
put('Additional info',after('additional information'),d.additional);
// Re-fire events top to bottom (including prefilled Contact Information) so every validator re-runs.
const touch=el=>{if(!el)return;el.focus();['input','change'].forEach(ev=>el.dispatchEvent(new Event(ev,{bubbles:true})));el.dispatchEvent(new Event('blur',{bubbles:true}));el.blur()};
[after('aircraft id'),lowerEl,after('upper'),after('center point'),after('radius'),after('start date',0),after('start date',1),after('end date',0),after('end date',1),after('contact information'),after('additional information'),coaEl].forEach(touch);
alert('SprayOps filled: '+(ok.join(', ')||'nothing')+(bad.length?'\\nCheck manually: '+bad.join(', '):'')+'\\nReview everything before pressing Submit.');
})();`;

export const BOOKMARKLET_HREF = `javascript:${encodeURIComponent(BOOKMARKLET_SRC)}`;
