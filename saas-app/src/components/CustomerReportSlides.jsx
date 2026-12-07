import React, { useLayoutEffect, useRef } from 'react';
import { wxKey } from '../utils/weather';
import { C, applyTheme } from '../utils/reportThemes';

export const SLIDE_W = 1280;
export const SLIDE_H = 720;


export const galFor = (rate, acres) => ((parseFloat(rate) || 0) * (parseFloat(acres) || 0)) / 128;
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
export const fmt = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : '—');
const fmtLocale = (n, d = 1) => (Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');

// Standalone l/I runs are Roman numerals typed with lowercase Ls ("Cavalry ll"); uppercase styling would otherwise show "LL".
export const cleanProductName = (name) => String(name || '').replace(/(^|\s)([lI]{2,4})(?=\s|$|\))/g, (_, sp, t) => `${sp}${'I'.repeat(t.length)}`);

const stripRepeatedPrefix = (s) => {
  const m = s.match(/^(.+?)\s*-\s*(\1.*)$/i);
  return m ? m[2] : s;
};

// Collapses "A - A 1 + A - A 2" style names into "A (Blocks 1–2)" so titles never overflow.
export const shortFieldName = (name) => {
  const raw = String(name || '').trim();
  if (!raw.includes('+')) return stripRepeatedPrefix(raw);
  const parts = raw.split('+').map((p) => stripRepeatedPrefix(p.trim())).filter(Boolean);
  const parsed = parts.map((p) => {
    const m = p.match(/^(.*?)\s*-\s*(\d+)$/);
    return m ? { base: m[1].trim(), block: Number(m[2]) } : { base: p, block: null };
  });
  if (parsed.length > 1 && parsed.every((p) => p.block !== null && p.base.toLowerCase() === parsed[0].base.toLowerCase())) {
    const blocks = [...new Set(parsed.map((p) => p.block))].sort((a, b) => a - b);
    const consecutive = blocks.every((b, i) => i === 0 || b === blocks[i - 1] + 1);
    const label = blocks.length === 1 ? `Block ${blocks[0]}` : consecutive ? `Blocks ${blocks[0]}\u2013${blocks[blocks.length - 1]}` : `Blocks ${blocks.join(', ')}`;
    return `${parsed[0].base} (${label})`;
  }
  const first = parts[0].split(' ')[0];
  if (parts.length > 1 && parts.every((p) => p.toLowerCase().startsWith(`${first.toLowerCase()} `))) {
    return [parts[0], ...parts.slice(1).map((p) => p.slice(first.length + 1))].join(' + ');
  }
  return parts.join(' + ');
};

const getFrame = () => ({ width: SLIDE_W, height: SLIDE_H, fontFamily: C.body, background: C.bg, position: 'relative', overflow: 'hidden', color: C.navy });



// Single-line text that grows or shrinks between min and max so it fills its container.

const FitText = ({ text, max, min, style }) => {

  const boxRef = useRef(null);

  const spanRef = useRef(null);

  useLayoutEffect(() => {

    const box = boxRef.current;

    const span = spanRef.current;

    if (!box || !span) return;

    span.style.fontSize = '100px';

    const natural = span.offsetWidth;

    const fit = natural ? (box.clientWidth / natural) * 100 : max;

    span.style.fontSize = `${Math.max(min, Math.min(max, fit))}px`;

  }, [text, max, min]);

  return (

    <div ref={boxRef} style={{ width: '100%', overflow: 'hidden', whiteSpace: 'nowrap', ...style }}>

      <span ref={spanRef} style={{ display: 'inline-block', fontSize: max }}>{text}</span>

    </div>

  );

};



const Wheat = ({ color, height = 220, style }) => {

  const grains = [];

  for (let i = 0; i < 7; i += 1) {

    const y = 34 + i * 22;

    grains.push(<ellipse key={`l${i}`} cx="20" cy={y} rx="6" ry="12" transform={`rotate(-28 20 ${y})`} />);

    grains.push(<ellipse key={`r${i}`} cx="40" cy={y} rx="6" ry="12" transform={`rotate(28 40 ${y})`} />);

  }

  return (

    <svg width={height * 0.27} height={height} viewBox="0 0 60 220" fill={color} style={style}>

      <rect x="29" y="14" width="2" height="206" />

      <ellipse cx="30" cy="14" rx="5" ry="13" />

      {grains}

    </svg>

  );

};



const Sun = ({ color, size = 160, style }) => (

  <svg width={size} height={size} viewBox="0 0 100 100" style={style}>

    <circle cx="50" cy="50" r="22" fill={color} />

    {Array.from({ length: 12 }, (_, i) => (

      <line key={i} x1="50" y1="12" x2="50" y2="22" stroke={color} strokeWidth="4" strokeLinecap="round" transform={`rotate(${i * 30} 50 50)`} />

    ))}

  </svg>

);



const rowStripes = (color, alpha = '22') => `repeating-linear-gradient(135deg, ${color}${alpha} 0px, ${color}${alpha} 12px, transparent 12px, transparent 26px)`;



const Footer = ({ company }) => (

  <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 40, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 34px', borderTop: `1px solid ${C.border}`, background: C.card, fontSize: 12, fontWeight: 700, color: C.slate, minWidth: 0 }}>

    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{String(company || '').toUpperCase()} | COMMERCIAL DRONE APPLICATION</span>

    <span style={{ fontWeight: 400, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>CONFIDENTIAL | PREPARED FOR CUSTOMER</span>

  </div>

);



const Header = ({ title, subtitle, badge, badgeColor, eyebrow, right }) => {

  const plain = C.header === 'plain';

  const bandBg = C.header === 'stripe' ? { background: C.navy, backgroundImage: rowStripes('#ffffff', '10') } : { background: C.navy };

  const ink = plain ? C.navy : '#ffffff';

  return (

    <div style={{ height: 100, boxSizing: 'border-box', display: 'flex', justifyContent: 'space-between', alignItems: plain ? 'flex-end' : 'center', gap: 20, padding: plain ? '0 34px 12px' : '0 34px', ...(plain ? { borderBottom: `3px solid ${C.accent}` } : { ...bandBg, borderBottom: `4px solid ${C.accent}` }) }}>

      <div style={{ flex: 1, minWidth: 0 }}>

        {eyebrow && <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase', color: plain ? C.teal : C.accent, marginBottom: 2 }}>{eyebrow}</div>}

        <div style={{ height: 40, display: 'flex', alignItems: 'center' }}>

          <FitText text={title} max={34} min={16} style={{ color: ink, fontWeight: 800, fontFamily: C.display, textTransform: C.titleCase }} />

        </div>

        {subtitle && !plain && <div style={{ color: 'rgba(255,255,255,0.72)', fontSize: 14, marginTop: 2 }}>{subtitle}</div>}

      </div>

      {badge && <div style={{ background: badgeColor || C.accent, color: '#fff', fontWeight: 800, fontSize: 15, padding: '10px 20px', borderRadius: 8, textTransform: 'uppercase', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{badge}</div>}

      {right && <div style={{ fontFamily: C.display, fontWeight: 800, fontSize: 24, color: plain ? C.teal : '#ffffff', whiteSpace: 'nowrap' }}>{right}</div>}

    </div>

  );

};



const Panel = ({ title, color = C.navy, children, style, legend }) => {

  const photo = color === C.teal;

  const bar = C.panel === 'bar';

  const dark = !bar && photo;

  return (

    <div style={{ background: dark ? C.navy : C.card, border: `1px solid ${dark ? C.navy : C.border}`, borderRadius: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column', ...style }}>

      <div style={bar

        ? { background: color, color: '#fff', fontWeight: 800, padding: '0 16px', height: 40, display: 'flex', alignItems: 'center', textTransform: 'uppercase' }

        : { color: dark ? C.accent : C.navy, fontWeight: 800, padding: '0 16px', height: 40, display: 'flex', alignItems: 'center', textTransform: 'uppercase', borderBottom: `2px solid ${dark ? 'rgba(255,255,255,0.15)' : C.border}` }}>

        <FitText text={title} max={15} min={9} />

      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: dark ? C.navy : C.card }}>{children}</div>

      {legend && <div style={{ background: C.card }}>{legend}</div>}

    </div>

  );

};



const Img = ({ src }) => <img src={src} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />;



const Spec = ({ label, children, tint, tag }) => (

  <div style={{ border: `1px solid ${tint ? C.tintBorder : C.border}`, background: tint ? C.tint : C.soft, borderRadius: 8, padding: '9px 13px' }}>

    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>

      <span style={{ fontSize: 10, fontWeight: 700, color: tint ? C.tintInk : C.slate, textTransform: 'uppercase' }}>{label}</span>

      {tag && <span style={{ fontSize: 9, fontWeight: 700, color: C.navy, background: C.border, borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap' }}>{tag}</span>}

    </div>

    <div style={{ fontSize: 15, fontWeight: 700, marginTop: 3, color: C.navy }}>{children}</div>

  </div>

);



export const TitleSlide = ({ report, company, totals }) => {

  applyTheme(report.theme);

  const v = C.titleVariant;

  const dark = v === 'dark' || v === 'rows';

  const ink = dark ? '#ffffff' : C.navy;

  const sub = dark ? 'rgba(255,255,255,0.72)' : C.slate;

  const line = dark ? 'rgba(255,255,255,0.18)' : C.border;

  const stats = [

    ['Total Treated Scope', `${fmt(totals.acres)} Acres`, ink],

    ['Carrier Rate', `${totals.gpa || '\u2014'} GPA`, C.accent],

    ['Fields Treated', totals.fields, ink],

    ['Application Window', totals.dates || '\u2014', ink],

  ];

  const bands = v === 'sky'

    ? { background: 'linear-gradient(180deg, #cfe6f2 0%, #e6f1f3 52%, #fbf7ef 53%)' }

    : { background: dark ? C.navy : C.bg };

  return (

    <div style={{ ...getFrame(), ...bands }}>

      {v === 'dark' && [0, 1, 2].map((i) => <Wheat key={i} color="rgba(217,119,6,0.30)" height={260 + i * 40} style={{ position: 'absolute', right: 90 + i * 70, bottom: 130, transform: `rotate(${6 - i * 6}deg)` }} />)}

      {v === 'rows' && <div style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 360, backgroundImage: rowStripes(C.accent, '38') }} />}

      {v === 'parchment' && (

        <>

          <div style={{ position: 'absolute', inset: 22, border: `2px solid ${C.accent}` }} />

          <div style={{ position: 'absolute', inset: 30, border: `1px solid ${C.border}` }} />

          <Wheat color={C.accent} height={230} style={{ position: 'absolute', right: 80, top: 60, opacity: 0.55, transform: 'rotate(12deg)' }} />

          <Wheat color={C.accent} height={190} style={{ position: 'absolute', right: 130, top: 90, opacity: 0.4, transform: 'rotate(-6deg)' }} />

        </>

      )}

      {v === 'sky' && (

        <>

          <Sun color="#f2b630" size={190} style={{ position: 'absolute', right: 90, top: 30 }} />

          <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 150, background: C.navy }} />

        </>

      )}

      <div style={{ position: 'absolute', left: 80, right: 80, top: 66 }}>

        <div style={{ color: v === 'sky' ? C.navy : C.accent, fontSize: 15, fontWeight: 800, letterSpacing: 1.4, textTransform: 'uppercase' }}>{company} | Commercial Drone Application</div>

        <div style={{ color: ink, fontFamily: C.display, fontSize: 54, fontWeight: 800, lineHeight: 1.08, marginTop: 16, maxWidth: 820 }}>{report.title || 'Application Report'}</div>

        <div style={{ color: sub, fontSize: 21, marginTop: 14, maxWidth: 780, lineHeight: 1.35 }}>{report.subtitle}</div>

      </div>

      <div style={{ position: 'absolute', left: 80, right: 80, top: v === 'sky' ? 360 : 372, display: 'flex', gap: 56, padding: '22px 0', borderTop: v === 'sky' ? 'none' : `1px solid ${line}`, borderBottom: v === 'sky' ? 'none' : `1px solid ${line}` }}>

        {stats.map(([label, value, color]) => (

          <div key={label}>

            <div style={{ color: sub, fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>

            <div style={{ color, fontFamily: C.display, fontSize: 34, fontWeight: 800, marginTop: 6 }}>{value}</div>

          </div>

        ))}

      </div>

      <div style={{ position: 'absolute', left: 80, right: 80, bottom: 40, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>

        <div style={{ display: 'flex', gap: 56 }}>

          <div>

            <div style={{ color: v === 'sky' ? 'rgba(255,255,255,0.7)' : sub, fontSize: 12, fontWeight: 700 }}>Prepared For</div>

            <div style={{ color: v === 'sky' ? '#fff' : ink, fontSize: 21, fontWeight: 800, marginTop: 4 }}>{report.customer}</div>

          </div>

          <div>

            <div style={{ color: v === 'sky' ? 'rgba(255,255,255,0.7)' : sub, fontSize: 12, fontWeight: 700 }}>Operator & Applicator</div>

            <div style={{ color: v === 'sky' ? '#fff' : ink, fontSize: 21, fontWeight: 800, marginTop: 4 }}>{report.applicator ? `${report.applicator} | ${company}` : company}</div>

          </div>

        </div>

        <div style={{ color: v === 'sky' ? 'rgba(255,255,255,0.7)' : sub, fontSize: 13 }}>CONFIDENTIAL | PREPARED FOR CUSTOMER</div>

      </div>

    </div>

  );

};



export const FieldSlide = ({ slide, opts = {}, products, report, company, mapUrl, fsaUrl, photoUrl, editorPlaceholders }) => {
  applyTheme(report.theme);
  const gpa = num(slide.gpa);
  const recordedProducts = new Set(slide.products || []);
  const applied = products.filter((p) => recordedProducts.has(p.name) && !(p.excluded || []).includes(slide.key));
  const wx = { ...slide.wx, ...(opts.wx || {}) };
  const has = (v) => v !== undefined && v !== null && v !== '';
  // Range text is only valid while the stored numbers still match what the lookup returned.
  const txt = wx.wxKey && wx.wxKey === wxKey(wx) && wx.windSpeedText && wx.tempText && wx.humidityText;
  // Several readings for one field show a wind range only when it varied by more than 2 mph.
  const speeds = (slide.wxReadings || []).map((r) => parseFloat(r.windSpeed)).filter(Number.isFinite);
  const windRange = speeds.length > 1 && Math.max(...speeds) - Math.min(...speeds) > 2 ? `${Math.min(...speeds)}\u2013${Math.max(...speeds)}` : null;
  const windSpread = txt && String(wx.windSpeedText).includes('\u2013');
  const windExtra = windSpread ? ` (avg ${wx.windSpeed}${has(wx.windMax) ? `, peak ${wx.windMax}` : ''})` : '';
  const wxText = [
    windRange ? `Wind ${windRange} mph ${wx.windDirection || ''}` : (has(wx.windSpeed) ? `Wind ${txt ? wx.windSpeedText : wx.windSpeed} mph ${(txt && wx.windDirectionText) || wx.windDirection || ''}${windExtra}` : null),
    has(wx.temp) ? (txt ? wx.tempText : `${wx.temp}°${wx.tempUnit || 'F'}`) : null,
    has(wx.humidity) ? (txt ? wx.humidityText : `${wx.humidity}% RH`) : null,
    has(wx.windGustOnSite) ? `Gust ${wx.windGustOnSite} mph (on-site)` : null,
  ].filter(Boolean).join('  |  ');
  // Lookup source only counts while the numbers are untouched; hand edits are reported as flight-log values.
  const fromApi = !!opts.wx || (wx.wxSource === 'api' && wx.wxKey === wxKey(wx));
  const fieldName = shortFieldName(slide.name);
  const timeText = slide.start ? `${slide.start}${slide.end ? ` – ${slide.end}` : ''}` : '';
  const leftImg = fsaUrl || mapUrl;
  const manualAcres = num(opts.manualAcres);
  const excludedAcres = num(opts.excludeAcres);
  const swatch = (bg) => ({ display: 'inline-block', width: 12, height: 12, background: bg, borderRadius: 2, marginRight: 6, verticalAlign: 'middle' });
  const legend = (opts.manualKml || opts.excludeKml) && !fsaUrl ? (
    <div style={{ display: 'flex', gap: 16, justifyContent: 'center', padding: '8px 12px', borderTop: `1px solid ${C.border}`, fontSize: 11, fontWeight: 700, color: C.navy }}>
      <span><span style={swatch('#9cd33b')} />Drone-mapped</span>
      {opts.manualKml && <span><span style={swatch('#f59e0b')} />Manual flight{manualAcres ? ` (${fmt(manualAcres)} ac)` : ''}</span>}
      {opts.excludeKml && <span><span style={swatch('#ef4444')} />Excluded{excludedAcres ? ` (${fmt(excludedAcres)} ac)` : ''}</span>}
    </div>
  ) : null;
  const timestampNote = photoUrl ? (
    <div style={{ padding: '6px 12px', borderTop: `1px solid ${C.border}`, fontSize: 9.5, fontStyle: 'italic', color: C.slate, lineHeight: 1.35 }}>
      {opts.approximateMap && <div style={{ color: C.amber, fontWeight: 700, fontStyle: 'normal', marginBottom: 3 }}>Approximate visual alignment; not a geospatially exact as-applied record.</div>}
      Timestamps stamped inside the yellow map image are raw controller UTC/system times; local application times are listed in the Date & Time card.
    </div>
  ) : null;
  const panels = [];
  panels.push({ id: 'map', title: `${fieldName} \u2014 ${fsaUrl ? 'USDA-FSA Map' : 'Co-op Work Order Boundary'}`, color: C.navy, src: leftImg, legend });
  if (photoUrl || editorPlaceholders) panels.push({ id: 'photo', title: `${fieldName} \u2014 As-Applied`, color: C.teal, src: photoUrl, empty: 'Upload controller photo', legend: timestampNote });

  return (
    <div style={getFrame()}>
      <Header title={fieldName} subtitle={`${report.customer || ''}${slide.date ? ` | ${slide.date}` : ''}`} eyebrow={`${slide.date || ''}${slide.crop ? ` | ${String(slide.crop).toUpperCase()} APPLICATION` : ''}`} right={slide.acres ? `${fmt(slide.acres)} Acres${gpa ? ` | ${fmt(gpa * slide.acres)} Gal Total` : ''}` : null} badge={opts.treatment} badgeColor={C.blue} />
      <div style={{ position: 'absolute', top: 120, bottom: 56, left: 34, right: 34, display: 'flex', gap: 20 }}>
        {panels.map((p) => (
          <Panel key={p.id} title={p.title} color={p.color} legend={p.legend} style={{ flex: panels.length === 1 ? 1.3 : 1 }}>
            {p.src ? <Img src={p.src} /> : <span style={{ color: C.slate, fontSize: 14 }}>{p.empty || 'Map unavailable (no boundary)'}</span>}
          </Panel>
        ))}
        <Panel title="Application & Field Specs" style={{ flex: 0.8 }}>
          <div style={{ width: '100%', height: '100%', padding: 16, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 9, alignSelf: 'flex-start', overflow: 'hidden' }}>
            <Spec label="Treated Acreage">
              <span style={{ fontSize: 28, fontWeight: 800, fontFamily: C.display }}>{slide.acres ? `${fmt(slide.acres)} Acres` : '—'}</span>
              {excludedAcres > 0 && slide.grossAcres > 0 && (
                <div style={{ fontSize: 11, fontWeight: 600, color: C.slate, marginTop: 2 }}>Work Order: {fmt(slide.grossAcres)} ac | Excluded: {fmt(excludedAcres)} ac</div>
              )}
              {manualAcres > 0 && slide.acres > 0 && (
                <div style={{ fontSize: 11, fontWeight: 600, color: C.slate, marginTop: 2 }}>Auto-Mapped: {fmt(Math.max(0, slide.acres - manualAcres))} ac | Manual Flight: {fmt(manualAcres)} ac</div>
              )}
            </Spec>
            {applied.length > 0 && (
              <Spec label={applied.length > 1 ? 'Products Applied (Tank Mix)' : 'Product Applied'} tint>
                {applied.map((p) => (
                  <div key={p.name} style={{ color: C.tintInk, lineHeight: 1.35 }}>{cleanProductName(p.name)}{p.rate ? ` @ ${p.rate} fl oz/ac` : ''}</div>
                ))}
              </Spec>
            )}
            <Spec label="Carrier Application Rate">{gpa || '—'} GPA{slide.acres && gpa ? ` (${fmt(gpa * slide.acres)} Gal Total)` : ''}</Spec>
            <Spec label="Date & Time">{slide.date || '—'}{timeText ? ` | ${timeText}` : ''}{slide.minutes ? ` (${Math.round(slide.minutes)} min)` : ''}</Spec>
            {opts.manualKml && (
              <div style={{ border: '1px solid #fcd34d', background: '#fffbeb', borderRadius: 8, padding: '9px 13px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: C.amber, textTransform: 'uppercase' }}>Manual Flight Coverage{manualAcres ? ` \u2014 ${fmt(manualAcres)} ac` : ''}</div>
                <div style={{ fontSize: 12, marginTop: 3, color: '#78350f', lineHeight: 1.35 }}>These areas were flown manually and are not recorded as an as-applied map in the drone software.</div>
              </div>
            )}
            {opts.excludeKml && (
              <div style={{ border: '1px solid #fca5a5', background: '#fef2f2', borderRadius: 8, padding: '9px 13px' }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: '#b91c1c', textTransform: 'uppercase' }}>Excluded Areas{excludedAcres ? ` \u2014 ${fmt(excludedAcres)} ac` : ''}</div>
                <div style={{ fontSize: 12, marginTop: 3, color: '#7f1d1d', lineHeight: 1.35 }}>{opts.excludeReason || 'These areas were removed from the work order boundary and were not treated.'}</div>
              </div>
            )}
            <Spec label={`${windRange ? 'Conditions Across Flights' : (fromApi || txt ? 'Conditions During Application' : 'Conditions at Start')}${timeText ? ` (${timeText})` : ''}`} tag={wxText ? '✓ From flight log' : null}>{wxText || 'Not recorded'}</Spec>
            {opts.notes && <Spec label="Notes"><span style={{ fontWeight: 400, fontSize: 13 }}>{opts.notes}</span></Spec>}
          </div>
        </Panel>
      </div>
      <Footer company={company} />
    </div>
  );
};

export const LedgerSlide = ({ slides, optsByKey, products, report, company, totals }) => {
  applyTheme(report.theme);
  const gridCols = `1.6fr 0.8fr ${products.map(() => '1fr').join(' ')} 1fr`;
  const maxRows = 14;
  const rowPad = slides.length <= 8 ? 9 : slides.length <= 10 ? 6 : 3;
  const rowFont = slides.length <= 10 ? 13 : 12;
  const isOmitted = (p, sl) => !(sl.products || []).includes(p.name) || (p.excluded || []).includes(sl.key);
  const productTotals = products.map((p) => slides.reduce((s, sl) => s + (isOmitted(p, sl) ? 0 : galFor(p.rate, sl.acres)), 0));
  const productAcres = products.map((p) => slides.reduce((s, sl) => s + (isOmitted(p, sl) ? 0 : sl.acres), 0));
  return (
    <div style={getFrame()}>
      <Header title="Master Application & Chemical Ledger" subtitle="Field audit, treated acreage & chemistry balances" eyebrow="FIELD AUDIT & CHEMISTRY BALANCES" right={`TOTAL: ${fmt(totals.acres)} ACRES`} />
      <div style={{ position: 'absolute', top: 120, left: 34, right: 34, bottom: 56, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 12, overflow: 'hidden' }}>
          <div style={{ display: 'grid', gridTemplateColumns: gridCols, background: C.tableHead, color: '#fff', fontSize: 11, fontWeight: 800, textTransform: 'uppercase', padding: '12px 16px', gap: 8 }}>
            <span>Field</span><span>Acres</span>{products.map((p) => <span key={p.name}>{cleanProductName(p.name)} (gal)</span>)}<span>Solution (gal)</span>
          </div>
          {slides.slice(0, maxRows).map((sl, i) => (
            <div key={sl.key} style={{ display: 'grid', gridTemplateColumns: gridCols, padding: `${rowPad}px 16px`, gap: 8, fontSize: rowFont, background: i % 2 ? C.soft : C.card, borderTop: `1px solid ${C.border}` }}>
              <span style={{ fontWeight: 700 }}>{shortFieldName(sl.name)}{optsByKey[sl.key]?.treatment ? ` (${optsByKey[sl.key].treatment})` : ''}</span>
              <span style={{ color: C.teal, fontWeight: 700 }}>{fmt(sl.acres)}</span>
              {products.map((p) => (isOmitted(p, sl)
                ? <span key={p.name} style={{ color: '#94a3b8', fontStyle: 'italic', fontSize: 12 }}>{'\u2014 (Omitted)'}</span>
                : <span key={p.name}>{fmt(galFor(p.rate, sl.acres))}</span>))}
              <span style={{ fontWeight: 700 }}>{fmt(num(sl.gpa) * sl.acres)}</span>
            </div>
          ))}
          {slides.length > maxRows && <div style={{ padding: '8px 16px', fontSize: 12, color: C.slate }}>+ {slides.length - maxRows} more fields included in totals</div>}
          <div style={{ display: 'grid', gridTemplateColumns: gridCols, padding: '12px 16px', gap: 8, fontSize: 14, fontWeight: 800, background: C.tableTotal, borderTop: `2px solid ${C.border}` }}>
            <span>TOTALS</span><span style={{ color: C.teal }}>{fmt(totals.acres)}</span>
            {productTotals.map((g, i) => <span key={i}>{fmt(g)}</span>)}
            <span style={{ color: C.teal }}>{fmt(slides.reduce((s, sl) => s + num(sl.gpa) * sl.acres, 0))}</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 16 }}>
          {products.slice(0, 4).map((p, i) => (
            <div key={p.name} style={{ flex: 1, background: C.card, border: `1px solid ${C.border}`, borderRadius: 12, overflow: 'hidden' }}>
              <div style={{ background: C.productColors[i % C.productColors.length], color: '#fff', fontSize: 12, fontWeight: 800, padding: '9px 14px', textTransform: 'uppercase' }}>{cleanProductName(p.name)} ({p.rate || '—'} oz/ac)</div>
              <div style={{ padding: '14px 16px' }}>
                <div style={{ fontSize: 28, fontWeight: 800, fontFamily: C.display }}>{fmt(productTotals[i])} Gal</div>
                <div style={{ fontSize: 12, color: C.slate, marginTop: 6 }}>{fmtLocale(productTotals[i] * 128)} fl oz total | {fmt(productTotals[i] / 2.5)} jugs (2.5 gal)</div>
                <div style={{ fontSize: 12, fontWeight: 700, color: C.teal, marginTop: 3 }}>{fmt(productAcres[i])} ac treated</div>
              </div>
            </div>
          ))}
        </div>
      </div>
      <Footer company={company} />
    </div>
  );
};
