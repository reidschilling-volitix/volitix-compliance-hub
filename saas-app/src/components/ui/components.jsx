import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Edit3, Trash2, Plus, X, Search, ChevronDown } from 'lucide-react';

export const tw = {
  input: "w-full bg-slate-950/50 border border-slate-800 p-4 rounded-2xl text-sm text-slate-200 outline-none focus:border-[#9cd33b]/60 focus:ring-4 focus:ring-[#9cd33b]/10 focus:bg-slate-900 transition-all duration-300 min-w-0 shadow-inner",
  label: "text-[10px] text-slate-400 font-black uppercase tracking-widest pl-1 truncate block group-focus-within:text-[#9cd33b] transition-colors",
  btnBase: "px-5 py-3.5 rounded-2xl font-black uppercase text-[11px] tracking-widest transition-all duration-300 flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.96] relative overflow-hidden group",
  btnPrimary: "bg-gradient-to-r from-[#9cd33b] to-[#7ab02b] text-[#020617] shadow-[0_0_15px_rgba(156,211,59,0.2)] hover:shadow-[0_0_25px_rgba(156,211,59,0.4)] border border-[#bce455]/50",
  btnSecondary: "bg-slate-800/80 backdrop-blur-md text-slate-200 hover:bg-slate-700 hover:shadow-lg border border-slate-700/50 hover:border-slate-600",
  btnDanger: "bg-red-500/10 text-red-500 hover:bg-red-500/20 border border-red-500/30 hover:border-red-500/50 hover:shadow-[0_0_15px_rgba(239,68,68,0.2)]",
  thead: "bg-slate-800/60 text-slate-400 text-[9px] font-black uppercase tracking-widest border-b border-slate-800",
  th: "p-6 text-left",
  tr: "hover:bg-slate-800/40 border-b border-slate-800/50 transition-colors",
  td: "p-6",
  actionBtnEdit: "text-blue-500 hover:text-blue-400 mr-4 p-2 transition-colors",
  actionBtnDel: "text-red-500 hover:text-red-400 p-2 transition-colors"
};

export const Card = ({ children, className = '', ...props }) => (
  <div className={`glass-card p-8 rounded-[2rem] shadow-[0_8px_30px_rgb(0,0,0,0.25)] backdrop-blur-md relative overflow-hidden ${className}`} {...props}>
    <div className="absolute top-0 left-0 w-full h-px bg-gradient-to-r from-transparent via-slate-600/30 to-transparent"></div>
    {children}
  </div>
);

export const Button = ({ children, onClick, variant = 'primary', className = '', type = 'button', disabled = false, ...props }) => {
  const variantClass = variant === 'primary' ? tw.btnPrimary : variant === 'secondary' ? tw.btnSecondary : tw.btnDanger;
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`${tw.btnBase} ${variantClass} ${className}`}
      {...props}
    >
      <div className="absolute inset-0 bg-white/20 translate-y-[-100%] group-hover:translate-y-[100%] transition-transform duration-500 ease-in-out"></div>
      <span className="relative z-10 flex items-center justify-center gap-2">{children}</span>
    </button>
  );
};

export const Input = ({ label, value, onChange, type = 'text', required, rightElement, className = '' }) => (
  <div className={`space-y-2 min-w-0 group ${className}`} onClick={(e) => e.stopPropagation()}>
    {label && <label className={tw.label}>{label}</label>}
    <div className="relative">
      <input
        type={type}
        value={value}
        onChange={onChange}
        required={required}
        className={`${tw.input} ${rightElement ? 'pr-12' : ''}`}
      />
      {rightElement && <div className="absolute right-4 top-1/2 -translate-y-1/2 flex items-center pointer-events-none">{rightElement}</div>}
    </div>
  </div>
);

export const Select = ({ label, value, onChange, required, children, className = '' }) => (
  <div className={`space-y-2 min-w-0 group ${className}`} onClick={(e) => e.stopPropagation()}>
    {label && <label className={tw.label}>{label}</label>}
    <select
      value={value}
      onChange={onChange}
      required={required}
      className={`${tw.input} font-bold`}
    >
      {children}
    </select>
  </div>
);

// Searchable replacement for the customer <select>; renders its list in a portal so card overflow can't clip it.
export const CustomerSelect = ({ label, value, onChange, customers = [], onAddNew, required, className = '', buttonClassName = '', placeholder = 'Select Customer...' }) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [rect, setRect] = useState(null);
  const btnRef = useRef(null);
  const popRef = useRef(null);

  const close = () => { setOpen(false); setSearch(''); };
  const toggle = () => {
    if (open) return close();
    setRect(btnRef.current.getBoundingClientRect());
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!popRef.current?.contains(e.target) && !btnRef.current?.contains(e.target)) close(); };
    const onScroll = (e) => { if (!popRef.current?.contains(e.target)) close(); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const q = search.trim().toLowerCase();
  const matches = customers.filter((c) => String(c.name || '').toLowerCase().includes(q));
  const pick = (name) => { onChange(name); close(); };

  return (
    <div className={`space-y-2 min-w-0 group ${className}`}>
      {label && <label className={tw.label}>{label}</label>}
      <button ref={btnRef} type="button" onClick={toggle} className={`${tw.input} font-bold flex items-center justify-between gap-2 text-left ${buttonClassName}`}>
        <span className={`truncate ${value ? '' : 'text-slate-500'}`}>{value || placeholder}</span>
        <ChevronDown size={14} className="shrink-0 text-slate-500" />
      </button>
      {required && <input tabIndex={-1} required value={value || ''} onChange={() => {}} className="absolute opacity-0 pointer-events-none h-0 w-0" aria-hidden="true" />}
      {open && rect && createPortal(
        <div
          ref={popRef}
          style={{ position: 'fixed', top: rect.bottom + 4, left: rect.left, width: rect.width, zIndex: 10001 }}
          className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl p-2 animate-fade-in"
        >
          <div className="relative mb-2">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') close();
                if (e.key === 'Enter') { e.preventDefault(); if (matches[0]) pick(matches[0].name); }
              }}
              placeholder="Search customers..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-200 outline-none focus:border-[#9cd33b]/60"
            />
          </div>
          <div className="max-h-56 overflow-y-auto">
            {matches.length === 0 && <p className="px-3 py-2 text-[10px] text-slate-500 font-bold uppercase tracking-widest">No matches</p>}
            {matches.map((c) => (
              <button key={c.id} type="button" onClick={() => pick(c.name)} className={`w-full text-left px-3 py-2 rounded-lg text-xs font-bold truncate hover:bg-slate-800 ${c.name === value ? 'text-[#9cd33b]' : 'text-slate-200'}`}>
                {String(c.name)}
              </button>
            ))}
          </div>
          {onAddNew && (
            <button type="button" onClick={() => { onAddNew(); close(); }} className="w-full text-left px-3 py-2 mt-1 border-t border-slate-800 text-xs font-black text-[#9cd33b] hover:bg-slate-800 rounded-lg">
              + Create New Customer
            </button>
          )}
        </div>,
        document.body
      )}
    </div>
  );
};

export const TextArea = ({ label, value, onChange, required, className = '' }) => (
  <div className={`space-y-2 min-w-0 group ${className}`} onClick={(e) => e.stopPropagation()}>
    {label && <label className={tw.label}>{label}</label>}
    <textarea
      value={value}
      onChange={onChange}
      required={required}
      rows={4}
      className={`${tw.input} h-32 resize-none`}
    />
  </div>
);

export const FormCard = ({ title, icon: Icon, children, onSubmit, onCancel, submitLabel = 'Save Record', onSecondarySubmit, secondarySubmitLabel }) => (
  <div className="flex flex-col items-start space-y-6 animate-fade-in min-w-0">
    {onCancel && (
      <div className="flex">
        <button
          type="button"
          onClick={onCancel}
          className="flex items-center gap-2 text-slate-400 hover:text-white font-black text-[10px] uppercase tracking-widest bg-slate-900 border border-slate-800 px-5 py-3 rounded-xl transition-colors hover:bg-slate-800"
        >
          <X size={14} /> Cancel
        </button>
      </div>
    )}
    <Card className="border-[#9cd33b]/20">
      <div className="flex items-center gap-5 font-black uppercase tracking-widest border-b border-slate-800 pb-6 mb-8 flex-wrap">
        {Icon && (
          <div className="p-4 bg-gradient-to-br from-[#9cd33b]/20 to-[#9cd33b]/5 border border-[#9cd33b]/30 rounded-[1.5rem] text-[#9cd33b] shrink-0 shadow-[0_0_15px_rgba(156,211,59,0.15)]">
            <Icon size={28} className="shrink-0" />
          </div>
        )}
        <span className="text-xl font-black uppercase tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-slate-100 to-slate-400 truncate">{title}</span>
      </div>
      <div className="space-y-8">
        {children}
        {onSubmit && (
          <div className="pt-8 border-t border-slate-800 space-y-3">
            <Button type="button" onClick={onSubmit} className="w-full py-5 text-sm">
              {submitLabel}
            </Button>
            {onSecondarySubmit && (
              <button
                type="button"
                onClick={onSecondarySubmit}
                className="w-full py-4 rounded-2xl border border-[#9cd33b]/40 text-[#9cd33b] font-black uppercase tracking-widest text-sm hover:bg-[#9cd33b]/10 transition-colors flex items-center justify-center gap-2"
              >
                {secondarySubmitLabel}
              </button>
            )}
          </div>
        )}
      </div>
    </Card>
  </div>
);

export const TableCard = ({ title, icon: Icon, children, actionLabel, onAction, secondaryActionLabel, onSecondaryAction }) => (
  <div className="flex flex-col items-start space-y-8 animate-fade-in min-w-0">
    <Card className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 !p-6 border-[#9cd33b]/20">
      <div className="flex items-center gap-5 min-w-0 flex-1">
        <div className="p-4 bg-gradient-to-br from-[#9cd33b]/20 to-[#9cd33b]/5 border border-[#9cd33b]/30 rounded-[1.5rem] text-[#9cd33b] shrink-0 shadow-[0_0_15px_rgba(156,211,59,0.15)]">
          {Icon && <Icon size={28} />}
        </div>
        <div className="min-w-0">
          <h2 className="text-xl font-black uppercase tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-slate-100 to-slate-400 truncate">{title}</h2>
          <p className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest mt-1 truncate">Manage Database Records</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-3 w-full md:w-auto shrink-0">
        {onSecondaryAction && (
          <Button variant="secondary" onClick={onSecondaryAction}>
            {secondaryActionLabel}
          </Button>
        )}
        {onAction && (
          <Button type="button" onClick={onAction} className="flex-1 md:flex-none">
            <Plus size={16} /> {actionLabel}
          </Button>
        )}
      </div>
    </Card>
    <div className="bg-slate-900/80 backdrop-blur-md border border-slate-700/50 rounded-[3rem] overflow-hidden shadow-2xl">
      <div className="overflow-x-auto">
        {children}
      </div>
    </div>
  </div>
);

export const ActionButtons = ({ onEdit, onDelete }) => (
  <div className="flex gap-2">
    {onEdit && (
      <button onClick={onEdit} className={tw.actionBtnEdit}>
        <Edit3 size={16} />
      </button>
    )}
    {onDelete && (
      <button onClick={() => { if (window.confirm('Are you sure you want to delete this record? This cannot be undone.')) onDelete(); }} className={tw.actionBtnDel}>
        <Trash2 size={16} />
      </button>
    )}
  </div>
);
