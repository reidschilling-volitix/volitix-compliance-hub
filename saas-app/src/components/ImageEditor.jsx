import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, RotateCcw, RotateCw, FlipHorizontal, FlipVertical, Crop, Sparkles } from 'lucide-react';
import { Button } from './ui/components';
import { canvasToLimitedJpeg, loadImageElement, renderEditedImage } from '../utils/reportMap';

const DEFAULTS = { rotation: 0, flipH: false, flipV: false, brightness: 0, contrast: 0, saturation: 0, sharpen: 0, upscale: false };

const Slider = ({ label, value, min, max, step = 1, onChange }) => (
  <label className="block space-y-1">
    <span className="flex justify-between text-[10px] font-black uppercase tracking-widest text-slate-400"><span>{label}</span><span className="text-slate-500">{value}</span></span>
    <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-[#9cd33b]" />
  </label>
);

// Edits one photo (orient, crop, tone, sharpen/upscale) and returns a size-limited JPEG data URL.
const ImageEditor = ({ src, onSave, onClose }) => {
  const [img, setImg] = useState(null);
  const [ops, setOps] = useState(DEFAULTS);
  const [crop, setCrop] = useState(null);
  const [cropMode, setCropMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const previewRef = useRef(null);
  const overlayRef = useRef(null);
  const dragStart = useRef(null);

  useEffect(() => { loadImageElement(src).then(setImg); }, [src]);

  // Preview works on a downscaled copy so sliders stay responsive.
  const small = useMemo(() => {
    if (!img) return null;
    const ratio = Math.min(1, 900 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * ratio);
    c.height = Math.round(img.height * ratio);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  }, [img]);

  useEffect(() => {
    if (!small || !previewRef.current) return;
    const out = renderEditedImage(small, { ...ops, upscale: 1, sharpen: ops.sharpen, crop: null });
    const target = previewRef.current;
    target.width = out.width;
    target.height = out.height;
    target.getContext('2d').drawImage(out, 0, 0);
  }, [small, ops]);

  const patch = (p) => setOps((o) => ({ ...o, ...p }));
  // Crop is relative to the oriented image, so any orientation change invalidates it.
  const orient = (p) => { setCrop(null); patch(p); };

  const pointFor = (e) => {
    const r = overlayRef.current.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const onDown = (e) => {
    if (!cropMode) return;
    overlayRef.current.setPointerCapture(e.pointerId);
    dragStart.current = pointFor(e);
    setCrop({ ...dragStart.current, w: 0, h: 0 });
  };
  const onMove = (e) => {
    if (!dragStart.current) return;
    const p = pointFor(e);
    const s = dragStart.current;
    setCrop({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
  };
  const onUp = () => {
    dragStart.current = null;
    setCrop((c) => (c && (c.w < 0.02 || c.h < 0.02) ? null : c));
  };

  const autoEnhance = () => setOps((o) => ({ ...o, contrast: 15, saturation: 10, sharpen: 0.6, upscale: true }));

  const save = async () => {
    setSaving(true);
    try {
      await new Promise((r) => setTimeout(r, 30));
      const canvas = renderEditedImage(img, { ...ops, crop, upscale: ops.upscale ? 1.5 : 1, maxWidth: 2000 });
      onSave(canvasToLimitedJpeg(canvas));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[10002] flex items-center justify-center p-4 bg-black/85">
      <div className="bg-slate-900 border border-slate-700 rounded-[2rem] w-full max-w-5xl max-h-[94vh] overflow-y-auto p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-black uppercase tracking-widest text-slate-100">Edit Photo</h3>
          <button type="button" onClick={onClose} className="p-2 text-slate-400 hover:text-slate-100"><X size={18} /></button>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 flex items-center justify-center bg-slate-950 rounded-2xl border border-slate-800 p-3 min-h-[300px]">
            {!img ? <span className="text-xs text-slate-500">Loading…</span> : (
              <div className="relative inline-block">
                <canvas ref={previewRef} style={{ display: 'block', maxWidth: '100%', maxHeight: '62vh' }} />
                <div
                  ref={overlayRef}
                  onPointerDown={onDown}
                  onPointerMove={onMove}
                  onPointerUp={onUp}
                  style={{ position: 'absolute', inset: 0, cursor: cropMode ? 'crosshair' : 'default', touchAction: cropMode ? 'none' : 'auto', overflow: 'hidden' }}
                >
                  {crop && (
                    <div style={{ position: 'absolute', left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%`, border: '2px dashed #9cd33b', boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)', pointerEvents: 'none' }} />
                  )}
                </div>
              </div>
            )}
          </div>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" className="!py-2 !px-3 !text-[10px]" onClick={() => orient({ rotation: (ops.rotation + 270) % 360 })}><RotateCcw size={13} /> Left</Button>
              <Button variant="secondary" className="!py-2 !px-3 !text-[10px]" onClick={() => orient({ rotation: (ops.rotation + 90) % 360 })}><RotateCw size={13} /> Right</Button>
              <Button variant="secondary" className="!py-2 !px-3 !text-[10px]" onClick={() => orient({ flipH: !ops.flipH })}><FlipHorizontal size={13} /> Flip</Button>
              <Button variant="secondary" className="!py-2 !px-3 !text-[10px]" onClick={() => orient({ flipV: !ops.flipV })}><FlipVertical size={13} /> Flip</Button>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant={cropMode ? 'primary' : 'secondary'} className="!py-2 !px-3 !text-[10px]" onClick={() => setCropMode((m) => !m)}><Crop size={13} /> {cropMode ? 'Drag on photo to crop' : 'Crop'}</Button>
              {crop && <Button variant="secondary" className="!py-2 !px-3 !text-[10px]" onClick={() => setCrop(null)}>Clear crop</Button>}
            </div>
            <Slider label="Brightness" value={ops.brightness} min={-50} max={50} onChange={(v) => patch({ brightness: v })} />
            <Slider label="Contrast" value={ops.contrast} min={-50} max={50} onChange={(v) => patch({ contrast: v })} />
            <Slider label="Color" value={ops.saturation} min={-100} max={100} onChange={(v) => patch({ saturation: v })} />
            <Slider label="Sharpen" value={ops.sharpen} min={0} max={1} step={0.05} onChange={(v) => patch({ sharpen: v })} />
            <label className="flex items-center gap-2 text-xs text-slate-200 font-bold"><input type="checkbox" checked={ops.upscale} onChange={(e) => patch({ upscale: e.target.checked })} /> Upscale 1.5× on save</label>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button variant="secondary" className="!py-2 !px-3 !text-[10px]" onClick={autoEnhance}><Sparkles size={13} /> Auto enhance</Button>
              <Button variant="secondary" className="!py-2 !px-3 !text-[10px]" onClick={() => { setOps(DEFAULTS); setCrop(null); }}>Reset</Button>
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={!img || saving}>{saving ? 'Saving…' : 'Apply'}</Button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default ImageEditor;
