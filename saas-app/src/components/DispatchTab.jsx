import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Send, Plus, Globe, X, Edit3, Trash2, MapPin, Eye } from 'lucide-react';
import { Button, Card, FormCard, Input, Select, TableCard, tw } from './ui/components';
import FieldMapper from './FieldMapper';
import WorkOrderViewModal from './WorkOrderViewModal';

const PESTICIDE_TYPES = ['Fungicide','Herbicide','Insecticide','Miticide','Nematicide','Plant Growth Regulator','Rodenticide','Other'];

const formatPhone = (value) => {
  const digits = value.replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
};

const makeField = () => ({ _fid: `f-${Date.now()}-${Math.random().toString(36).slice(2)}`, name: '', acres: '', kmlData: null, kmlFileName: '', latDec: '', lonDec: '', finalLat: '', finalLon: '', products: [''], appRate: '' });

const defaultDispatchState = {
  id: '',
  title: '',
  customer: '',
  acres: '',
  chemical: '',
  appRate: '',
  status: 'Pending',
  sprayWindowStart: '',
  sprayWindowEnd: '',
  fields: [makeField()],
  // legacy single-field coords kept for backwards compat with old records
  kmlData: null,
  kmlFileName: '',
  latDec: '',
  lonDec: '',
};

const getStatusColor = (status) => {
  switch (status) {
    case 'Pending': return 'bg-slate-800/80 text-slate-300 border-slate-700';
    case 'Scheduled': return 'bg-[#9cd33b]/10 text-[#9cd33b] border-[#9cd33b]/20';
    case 'Completed': return 'bg-blue-500/10 text-blue-400 border-blue-500/20';
    default: return 'bg-slate-800/80 text-slate-300 border-slate-700';
  }
};

const DispatchTab = ({ workOrders, setWorkOrders, customers, products, notify, customUser, onAddCustomer, onAddProduct, defaultLat, defaultLon }) => {
  const [isEditing, setIsEditing] = useState(false);
  const [state, setState] = useState(defaultDispatchState);
  const [inlineCustomer, setInlineCustomer] = useState(false);
  const [inlineProduct, setInlineProduct] = useState(false);
  const [newCustData, setNewCustData] = useState({ name: '', contactName: '', email: '', phone: '', address: '', city: '', state: '', zip: '' });
  const [newProdData, setNewProdData] = useState({ name: '', pesticideType: '', defaultRate: '' });
  const [activeMapFieldIdx, setActiveMapFieldIdx] = useState(null);
  const [mapViewJob, setMapViewJob] = useState(null);
  const [mapViewFieldIdx, setMapViewFieldIdx] = useState(0);
  const [viewDetailJob, setViewDetailJob] = useState(null);
  const kmlRefs = useRef({});

  // Ensure fields array is always populated (handles old records without fields)
  const fields = (state.fields && state.fields.length > 0) ? state.fields : [makeField()];

  const updateField = (idx, patch) => {
    setState((prev) => {
      const next = [...(prev.fields && prev.fields.length > 0 ? prev.fields : [makeField()])];
      next[idx] = { ...next[idx], ...patch };
      return { ...prev, fields: next };
    });
  };

  const addField = () => {
    setState((prev) => ({ ...prev, fields: [...(prev.fields || []), makeField()] }));
  };

  const removeField = (idx) => {
    setState((prev) => {
      const next = [...(prev.fields || [])];
      next.splice(idx, 1);
      return { ...prev, fields: next.length > 0 ? next : [makeField()] };
    });
  };

  const handleKml = (idx, e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      updateField(idx, { kmlData: ev.target?.result || null, kmlFileName: file.name });
      notify(`Boundary file attached to Field ${idx + 1} (${Number(fields[idx]?.acres || 0).toFixed(2)} acres).`, 'success');
    };
    reader.readAsText(file);
  };

  const handleCreateCustomer = () => {
    if (!newCustData.name) {
      notify('Customer name is required.', 'error');
      return;
    }
    const created = onAddCustomer ? onAddCustomer({ ...newCustData }) : { ...newCustData, id: `c-${Date.now()}` };
    setState((prev) => ({ ...prev, customer: created.name }));
    setInlineCustomer(false);
    setNewCustData({ name: '', contactName: '' });
    notify('Customer created for dispatch.', 'success');
  };

  const handleCreateProduct = () => {
    if (!newProdData.name) {
      notify('Product name is required.', 'error');
      return;
    }
    const created = onAddProduct ? onAddProduct({ ...newProdData }) : { ...newProdData, id: `p-${Date.now()}` };
    setState((prev) => ({ ...prev, chemical: created.name }));
    setInlineProduct(false);
    setNewProdData({ name: '', pesticideType: '', defaultRate: '', inventory: '' });
    notify('Product created for dispatch.', 'success');
  };

  const handleSubmit = () => {
    if (!state.title || !state.customer) {
      notify('Job title and customer are required.', 'error');
      return;
    }
    const totalAcres = fields.reduce((sum, f) => sum + (parseFloat(f.acres) || 0), 0);
    const now = new Date();
    // Normalize products array so every consumer can read job.products reliably
    const allProducts = [...new Set(fields.flatMap((f) => (f.products || []).filter(Boolean)))];
    const normalizedProducts = allProducts.length > 0 ? allProducts : (state.chemical ? [state.chemical] : []);
    // Propagate field[0] coords to top level so all views can find them
    const firstField = fields[0] || {};
    const topLat = firstField.finalLat || firstField.latDec || state.finalLat || state.latDec || '';
    const topLon = firstField.finalLon || firstField.lonDec || state.finalLon || state.lonDec || '';
    const finalState = customUser?.role === 'Dispatcher'
      ? { ...state, fields, acres: String(totalAcres.toFixed(2)), products: normalizedProducts, status: 'Pending Dispatch', date: '', isScheduled: false, createdBy: customUser?.username || '', dispatcherEmail: customUser?.email || '', sprayWindowStart: state.sprayWindowStart || '', sprayWindowEnd: state.sprayWindowEnd || '', createdAt: state.createdAt || now.toISOString(), finalLat: topLat, finalLon: topLon, latDec: topLat, lonDec: topLon }
      : { ...state, fields, acres: String(totalAcres.toFixed(2)), products: normalizedProducts, createdBy: state.createdBy || customUser?.username || '', dispatcherEmail: state.dispatcherEmail || customUser?.email || '', sprayWindowStart: state.sprayWindowStart || '', sprayWindowEnd: state.sprayWindowEnd || '', createdAt: state.createdAt || now.toISOString(), finalLat: topLat, finalLon: topLon, latDec: topLat, lonDec: topLon };

    if (state.id) {
      setWorkOrders((prev) => prev.map((item) => (item.id === state.id ? finalState : item)));
    } else {
      setWorkOrders((prev) => [{ ...finalState, id: `disp-${Date.now()}` }, ...prev]);
    }
    setState(defaultDispatchState);
    setIsEditing(false);
    notify('Dispatch order sent to ops.', 'success');
  };

  const handleDelete = (id) => {
    setWorkOrders((prev) => prev.filter((item) => item.id !== id));
    notify('Dispatch order deleted.', 'success');
  };


  // --- Map/FieldMapper/Google Earth/KML UI for all roles ---
  // (Each field card has its own FieldMapper controlled by activeMapFieldIdx)

  const mapViewFields = mapViewJob ? (() => {
    if (Array.isArray(mapViewJob.fields) && mapViewJob.fields.length > 0) {
      return mapViewJob.fields.filter((f) => f.kmlData || (f.latDec && f.lonDec));
    }
    if (mapViewJob.kmlData || (mapViewJob.finalLat && mapViewJob.finalLon)) {
      return [{ _fid: 'legacy', name: mapViewJob.locationName || mapViewJob.title || 'Field', kmlData: mapViewJob.kmlData, latDec: mapViewJob.finalLat || mapViewJob.latDec, lonDec: mapViewJob.finalLon || mapViewJob.lonDec }];
    }
    return [];
  })() : [];

  return (
    <>
      {isEditing ? (
    <FormCard title={state.id ? 'Edit Work Order' : 'Send New Work Order'} icon={Send} onSubmit={handleSubmit} onCancel={() => { setIsEditing(false); setState(defaultDispatchState); }} submitLabel="Submit Order to Ops">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 min-w-0">
        <Input label="Job Title" value={state.title} onChange={(e) => setState({ ...state, title: e.target.value })} required />
        <div className="flex flex-col gap-2 min-w-0">
          <Select
            label="Customer"
            value={inlineCustomer ? 'ADD_NEW' : state.customer}
            onChange={(e) => {
              if (e.target.value === 'ADD_NEW') {
                setInlineCustomer(true);
              } else {
                setInlineCustomer(false);
                setState({ ...state, customer: e.target.value });
              }
            }}
            required
          >
            <option className="bg-slate-900" value="">
              Select Customer...
            </option>
            {customers.map((customer) => (
              <option className="bg-slate-900" key={customer.id} value={customer.name}>
                {customer.name}
              </option>
            ))}
            <option className="bg-slate-800 text-[#9cd33b]" value="ADD_NEW">
              + Create New Customer
            </option>
          </Select>
          {inlineCustomer && (
            <div className="p-6 bg-slate-950 border border-[#9cd33b]/50 rounded-2xl space-y-4 min-w-0 mt-2">
              <div className="flex justify-between items-center border-b border-slate-800 pb-3">
                <span className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest">New Customer</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Input label="Company / Farm Name" value={newCustData.name} onChange={(e) => setNewCustData({ ...newCustData, name: e.target.value })} required />
                <Input label="Contact Name" value={newCustData.contactName} onChange={(e) => setNewCustData({ ...newCustData, contactName: e.target.value })} />
                <Input label="Email" type="email" value={newCustData.email} onChange={(e) => setNewCustData({ ...newCustData, email: e.target.value })} />
                <Input label="Phone" type="tel" placeholder="(555) 123-4567" value={newCustData.phone} onChange={(e) => setNewCustData({ ...newCustData, phone: formatPhone(e.target.value) })} />
                <Input label="Address" value={newCustData.address} onChange={(e) => setNewCustData({ ...newCustData, address: e.target.value })} className="md:col-span-2" />
                <Input label="City" value={newCustData.city} onChange={(e) => setNewCustData({ ...newCustData, city: e.target.value })} />
                <Input label="State" value={newCustData.state} onChange={(e) => setNewCustData({ ...newCustData, state: e.target.value })} />
                <Input label="Zip" value={newCustData.zip} onChange={(e) => setNewCustData({ ...newCustData, zip: e.target.value })} />
              </div>
              <div className="flex flex-wrap gap-3 pt-2">
                <Button onClick={handleCreateCustomer} className="py-2 px-3 text-[9px]">
                  Save Customer
                </Button>
                <Button variant="secondary" onClick={() => { setInlineCustomer(false); setNewCustData({ name: '', contactName: '', email: '', phone: '', address: '', city: '', state: '', zip: '' }); }} className="py-2 px-3 text-[9px]">
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
        {/* Total acreage summary when multiple fields */}
        {fields.length > 1 && (
          <div className="md:col-span-2 px-4 py-2 bg-[#9cd33b]/10 border border-[#9cd33b]/20 rounded-xl text-[10px] font-black uppercase tracking-widest text-[#9cd33b]">
            Total Acreage: {fields.reduce((s, f) => s + (parseFloat(f.acres) || 0), 0).toFixed(2)} ac across {fields.length} fields
          </div>
        )}

        {/* Multi-field cards */}
        {fields.map((field, idx) => (
          <div key={field._fid || idx} className="md:col-span-2 bg-slate-950 p-5 rounded-3xl border border-slate-800 space-y-4 min-w-0">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <span className="text-[10px] font-black uppercase tracking-widest text-[#9cd33b]">Field {idx + 1}</span>
              {fields.length > 1 && (
                <button type="button" onClick={() => removeField(idx)} className="text-red-400 hover:text-red-300 transition-colors p-1 rounded-lg hover:bg-red-500/10">
                  <X size={14} />
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Field Name / Location"
                value={field.name}
                onChange={(e) => updateField(idx, { name: e.target.value })}
                placeholder={`Field ${idx + 1}`}
              />
              <Input
                type="number"
                label="Acreage"
                value={field.acres}
                onChange={(e) => updateField(idx, { acres: e.target.value })}
              />
            </div>
            {/* Per-field product and app rate */}
            <div className="space-y-2 min-w-0">
              <label className={tw.label}>Products / Chemicals</label>
              {(field.products && field.products.length > 0 ? field.products : ['']).map((productName, pIdx) => (
                <div key={pIdx} className="flex gap-2 items-center">
                  <select
                    className={tw.input + ' flex-1'}
                    value={productName || ''}
                    onChange={(e) => {
                      const updated = [...(field.products && field.products.length ? field.products : [''])];
                      updated[pIdx] = e.target.value;
                      updateField(idx, { products: updated });
                    }}
                  >
                    <option className="bg-slate-900" value="" disabled>Select Product...</option>
                    {products.map((p) => (
                      <option className="bg-slate-900" key={p.id} value={p.name}>
                        {p.name}{p.pesticideType ? ` (${p.pesticideType})` : ''}
                      </option>
                    ))}
                  </select>
                  {field.products && field.products.length > 1 && (
                    <button
                      type="button"
                      className="shrink-0 p-2 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-500/10 transition-colors"
                      onClick={() => {
                        const updated = (field.products || []).filter((_, pi) => pi !== pIdx);
                        updateField(idx, { products: updated.length > 0 ? updated : [''] });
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
                onClick={() => updateField(idx, { products: [...(field.products && field.products.length ? field.products : ['']), ''] })}
              >
                + Add Product
              </button>
            </div>
            <div className="min-w-0">
              <Input
                label="App Rate"
                type="number"
                step="any"
                value={field.appRate || ''}
                onChange={(e) => updateField(idx, { appRate: e.target.value })}
                rightElement={<span className="text-[9px] text-slate-500 font-black">GPA</span>}
              />
            </div>
            {/* Per-field coordinate entry */}
            <div className="pt-2 border-t border-slate-800/60 space-y-3">
              <p className={tw.label}>Coordinates (Decimal)</p>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Latitude"
                  type="number"
                  step="any"
                  placeholder="e.g. 38.530"
                  value={field.latDec || ''}
                  onChange={(e) => updateField(idx, { latDec: e.target.value, finalLat: e.target.value })}
                />
                <Input
                  label="Longitude"
                  type="number"
                  step="any"
                  placeholder="e.g. -90.237"
                  value={field.lonDec || ''}
                  onChange={(e) => updateField(idx, { lonDec: e.target.value, finalLon: e.target.value })}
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
                <Button variant="danger" className="shrink-0 py-2 px-3" onClick={() => updateField(idx, { kmlData: null, kmlFileName: '' })}>
                  <X size={14} />
                </Button>
              )}
              <input
                ref={(el) => { kmlRefs.current[idx] = el; }}
                type="file"
                accept=".kml"
                className="hidden"
                onChange={(e) => handleKml(idx, e)}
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
                updateField(idx, {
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

        {/* Add Field button */}
        <div className="md:col-span-2">
          <button
            type="button"
            onClick={addField}
            className="w-full py-3 rounded-2xl border border-dashed border-[#9cd33b]/40 text-[#9cd33b] text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2 hover:bg-[#9cd33b]/5 transition-colors"
          >
            <Plus size={14} />
            Add Another Field
          </button>
        </div>

      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Input
          label="Spray Window Start"
          type="date"
          value={state.sprayWindowStart || ''}
          onChange={(e) => setState({ ...state, sprayWindowStart: e.target.value })}
        />
        <Input
          label="Spray Window End"
          type="date"
          value={state.sprayWindowEnd || ''}
          onChange={(e) => setState({ ...state, sprayWindowEnd: e.target.value })}
        />
      </div>
    </FormCard>
  ) : (
    <div className="space-y-6 animate-fade-in min-w-0">
      {/* Removed redundant My Orders/Dispatcher order queue section for dispatchers */}

      <TableCard title="My Dispatched Orders" icon={Send} actionLabel="Send New Order" onAction={() => setIsEditing(true)}>
        <table className="w-full text-left min-w-[700px]">
          <thead className={tw.thead}>
            <tr>
              <th className={tw.th}>Job Info</th>
              <th className={tw.th}>Client / Products</th>
              <th className={tw.th}>Acreage</th>
              <th className={tw.th}>App Vol (GPA)</th>
              <th className={tw.th}>Geolocation</th>
              <th className={tw.th}>Status</th>
              <th className={`${tw.th} text-right`}>Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/40">
            {workOrders.length === 0 ? (
              <tr>
                <td colSpan="4" className="p-8 text-center text-slate-500 font-bold uppercase tracking-widest text-[10px]">
                  No orders submitted yet.
                </td>
              </tr>
            ) : (
              workOrders.map((job) => (
                <tr key={job.id} className={tw.tr}>
                  <td className={tw.td}>
                    <p className="font-black text-slate-200 text-sm break-words">{String(job.title || 'Untitled Job')}</p>
                    <p className="text-[10px] text-slate-400 font-mono mt-1 uppercase break-words">{String(job.customer)}</p>
                  </td>
                  <td className={tw.td}>
                    {(Array.isArray(job.products) && job.products.length > 0)
                      ? job.products.map((prod, i) => <span key={i} className="block text-[10px] text-[#9cd33b] font-bold uppercase break-words">{prod}</span>)
                      : <span className="text-[10px] text-[#9cd33b] font-bold uppercase break-words">{String(job.chemical)}</span>}
                  </td>
                  <td className={tw.td}>{Number(job.acres).toFixed(2)}</td>
                  <td className={tw.td}>{job.appRate ? `${job.appRate} GPA` : ''}</td>
                  <td className={tw.td}>
                    {Array.isArray(job.fields) && job.fields.length > 0 ? (
                      <div className="space-y-0.5">
                        {job.fields.map((f, i) => (
                          <div key={i} className="text-[10px] text-slate-400 font-mono">
                            {f.name || `Field ${i + 1}`}{f.acres ? ` — ${Number(f.acres).toFixed(2)} ac` : ''}{f.kmlFileName ? ` (${f.kmlFileName})` : f.latDec && f.lonDec ? ` (${f.latDec}, ${f.lonDec})` : ''}
                          </div>
                        ))}
                      </div>
                    ) : job.finalLat && job.finalLon ? (
                      <span className="text-[10px] text-slate-400 font-mono">{job.finalLat}, {job.finalLon}</span>
                    ) : job.kmlFileName ? (
                      <span className="text-[10px] text-slate-400 font-mono">{job.kmlFileName}</span>
                    ) : (
                      <span className="text-[10px] text-slate-400 font-mono">N/A</span>
                    )}
                  </td>
                  <td className={tw.td}>
                    <div className={`inline-flex items-center px-3 py-1 rounded-full text-[9px] font-black uppercase tracking-widest border ${getStatusColor(job.status)}`}>
                      {job.status}
                    </div>
                  </td>
                  <td className={`${tw.td} text-right whitespace-nowrap`}>
                    <div className="flex justify-end gap-2 items-center">
                        <button
                          type="button"
                          title="View Details"
                          onClick={() => setViewDetailJob(job)}
                          className="p-2 rounded-lg text-slate-500 hover:text-[#9cd33b] hover:bg-[#9cd33b]/10 transition-colors"
                        >
                          <Eye size={16} />
                        </button>
                        {(() => {
                          const jobFields = Array.isArray(job.fields) ? job.fields.filter((f) => f.kmlData || (f.latDec && f.lonDec)) : [];
                          const hasMap = jobFields.length > 0 || job.kmlData || (job.finalLat && job.finalLon);
                          return hasMap ? (
                            <button
                              type="button"
                              title="View Map"
                              onClick={() => { setMapViewJob(job); setMapViewFieldIdx(0); }}
                              className="p-2 rounded-lg text-blue-400 hover:bg-blue-500/10 transition-colors"
                            >
                              <MapPin size={16} />
                            </button>
                          ) : null;
                        })()}
                        <button onClick={() => { setState(job); setIsEditing(true); }} className={tw.actionBtnEdit}><Edit3 size={16} /></button>
                        <button onClick={() => handleDelete(job.id)} className={tw.actionBtnDel}><Trash2 size={16} /></button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableCard>
    </div>
  )}
  {viewDetailJob && (
    <WorkOrderViewModal
      job={viewDetailJob}
      onClose={() => setViewDetailJob(null)}
      onEdit={() => { setViewDetailJob(null); setState(viewDetailJob); setIsEditing(true); }}
    />
  )}
  {mapViewJob && createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 rounded-[2.5rem] shadow-2xl w-full max-w-3xl flex flex-col animate-fade-in" style={{ maxHeight: '90vh' }}>
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-500/10 rounded-xl text-blue-400"><MapPin size={16} /></div>
                <div>
                  <h3 className="text-sm font-black uppercase tracking-tight text-slate-100">{mapViewJob.title || mapViewJob.customer}</h3>
                  <p className="text-[9px] text-slate-500 uppercase tracking-widest">{mapViewFields.length} field{mapViewFields.length !== 1 ? 's' : ''} with boundaries</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {(() => {
                  const f = mapViewFields[mapViewFieldIdx];
                  const lat = mapViewJob.accessLat || f?.finalLat || f?.latDec || mapViewJob.finalLat || mapViewJob.latDec;
                  const lon = mapViewJob.accessLon || f?.finalLon || f?.lonDec || mapViewJob.finalLon || mapViewJob.lonDec;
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
                <button type="button" onClick={() => setMapViewJob(null)} className="p-2 rounded-xl text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-colors"><X size={16} /></button>
              </div>
            </div>
            {mapViewFields.length > 1 && (
              <div className="flex gap-2 px-6 pt-4 shrink-0 flex-wrap">
                {mapViewFields.map((f, i) => (
                  <button key={f._fid || i} type="button" onClick={() => setMapViewFieldIdx(i)}
                    className={`px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest border transition-all ${mapViewFieldIdx === i ? 'bg-[#9cd33b] text-[#020617] border-[#9cd33b]' : 'bg-slate-900 text-slate-400 border-slate-800 hover:border-slate-600'}`}>
                    {f.name || `Field ${i + 1}`}
                  </button>
                ))}
              </div>
            )}
            <div className="flex-1 overflow-hidden p-4 min-h-[400px]">
              {mapViewFields.length > 0 ? (
                <FieldMapper open={true} readOnly={true}
                  initialLat={mapViewFields[mapViewFieldIdx]?.latDec}
                  initialLon={mapViewFields[mapViewFieldIdx]?.lonDec}
                  initialKml={mapViewFields[mapViewFieldIdx]?.kmlData}
                  embedded={true} onClose={() => setMapViewJob(null)}
                />
              ) : (
                <div className="flex items-center justify-center h-full text-slate-600 text-[10px] font-black uppercase tracking-widest">No boundary data available</div>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
};

export default DispatchTab;
