import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { Camera, X } from 'lucide-react';
import { tw } from './ui/components';
import { db } from '../firebase.js';
import { appId } from '../utils/config';
import { compressImageFile, flightLogPhotoId, FLIGHT_LOG_PHOTO_SCOPE, PHOTO_KINDS } from '../utils/reportMap';
import { upsertTenantRecord, deleteTenantRecord } from '../services/tenantDataService';

// Stores as-applied photos in report_images so the flight log doc stays small and customer reports can reuse them.
const AsAppliedPhoto = ({ logId, tenantId, notify }) => {
  const [photos, setPhotos] = useState({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setPhotos({});
    if (!logId) return undefined;
    PHOTO_KINDS.forEach((kind) => {
      getDoc(doc(db, 'artifacts', appId, 'public', 'data', 'report_images', flightLogPhotoId(logId, kind)))
        .then((snap) => { if (!cancelled && snap.exists()) setPhotos((p) => ({ ...p, [kind]: snap.data().dataUrl })); })
        .catch(() => {});
    });
    return () => { cancelled = true; };
  }, [logId]);

  const upload = async (files) => {
    const free = PHOTO_KINDS.filter((k) => !photos[k]);
    if (!files.length) return;
    if (files.length > free.length) notify?.(`Only ${PHOTO_KINDS.length} photos fit per log; extra files were skipped.`, 'info');
    setBusy(true);
    try {
      for (const [i, file] of files.slice(0, free.length).entries()) {
        const kind = free[i];
        const dataUrl = await compressImageFile(file);
        if (dataUrl.length > 900000) { notify?.('A photo was too large even after compression and was skipped.', 'error'); continue; }
        await upsertTenantRecord('report_images', { id: flightLogPhotoId(logId, kind), tenantId, reportId: FLIGHT_LOG_PHOTO_SCOPE, slideKey: logId, kind, dataUrl });
        setPhotos((p) => ({ ...p, [kind]: dataUrl }));
      }
      notify?.('As-applied photos saved to this flight record.', 'success');
    } catch (err) {
      notify?.(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = (kind) => {
    deleteTenantRecord('report_images', flightLogPhotoId(logId, kind));
    setPhotos((p) => { const n = { ...p }; delete n[kind]; return n; });
  };

  const count = Object.keys(photos).length;

  return (
    <div className="space-y-2 min-w-0">
      <label className={tw.label}>As-Applied Map Photos</label>
      <div className="flex flex-wrap items-center gap-3 p-3 rounded-2xl bg-slate-900/30 border border-slate-800">
        {PHOTO_KINDS.filter((k) => photos[k]).map((kind) => (
          <div key={kind} className="relative">
            <img src={photos[kind]} alt="As-applied" className="h-20 w-20 object-cover rounded-xl border border-slate-700" />
            <button type="button" onClick={() => remove(kind)} className="absolute -top-2 -right-2 bg-slate-950 border border-slate-700 rounded-full p-0.5 text-red-400 hover:text-red-300"><X size={12} /></button>
          </div>
        ))}
        {count < PHOTO_KINDS.length && (
          <label className={`${tw.btnBase} ${tw.btnSecondary} cursor-pointer !py-2.5 !text-[10px]`}>
            <Camera size={13} /> {busy ? 'Saving…' : count ? 'Add Another' : 'Add Photo'}
            <input type="file" accept="image/*" multiple className="hidden" disabled={busy} onChange={(e) => { upload([...e.target.files]); e.target.value = ''; }} />
          </label>
        )}
      </div>
      <p className="text-[9px] text-slate-500 uppercase tracking-widest">Several photos of one log are combined into a single as-applied map in customer reports.</p>
    </div>
  );
};

export default AsAppliedPhoto;
