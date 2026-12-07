import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from './ui/components';

// Before/after review so AI output is never applied without an explicit accept.
const AiPreview = ({ task, onAccept, onRetry, onClose }) => createPortal(
  <div className="fixed inset-0 z-[10002] flex items-center justify-center p-4 bg-black/85">
    <div className="bg-slate-900 border border-slate-700 rounded-[2rem] w-full max-w-5xl max-h-[94vh] overflow-y-auto p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-black uppercase tracking-widest text-slate-100">{task.mode === 'merge' ? 'AI Merge' : 'AI Clean Up'}</h3>
        <button type="button" onClick={onClose} className="p-2 text-slate-400 hover:text-slate-100"><X size={18} /></button>
      </div>
      {task.status === 'running' && <p className="text-center text-xs text-slate-300 py-16">Working on it. This can take up to a minute…</p>}
      {task.status === 'error' && <p className="text-center text-xs text-red-400 py-10">{task.error}</p>}
      {task.status === 'done' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Before</p>
            <div className="flex flex-wrap gap-2 bg-slate-950 border border-slate-800 rounded-2xl p-2">
              {task.before.map((src, i) => <img key={i} src={src} alt="" className="max-h-[55vh] max-w-full object-contain rounded-lg" style={{ flex: '1 1 40%' }} />)}
            </div>
          </div>
          <div className="space-y-2">
            <p className="text-[10px] font-black uppercase tracking-widest text-[#9cd33b]">After</p>
            <div className="flex flex-wrap gap-2 bg-slate-950 border border-[#9cd33b]/40 rounded-2xl p-2">
              {task.after.map((src, i) => <img key={i} src={src} alt="" className="max-h-[55vh] max-w-full object-contain rounded-lg" style={{ flex: '1 1 40%' }} />)}
            </div>
          </div>
        </div>
      )}
      {task.status === 'done' && <p className="text-[10px] text-slate-500">{task.approximate ? 'Approximate visual alignment based on the work-order map. Not a geospatially exact as-applied record.' : 'AI edits can misplace or invent detail. Check the result against the original before accepting.'}</p>}
      <div className="flex justify-end gap-3">
        <Button variant="secondary" onClick={onClose}>{task.status === 'done' ? 'Discard' : 'Close'}</Button>
        {task.status !== 'running' && <Button variant="secondary" onClick={onRetry}>Try again</Button>}
        {task.status === 'done' && <Button onClick={onAccept}>Use this result</Button>}
      </div>
    </div>
  </div>,
  document.body
);

export default AiPreview;
