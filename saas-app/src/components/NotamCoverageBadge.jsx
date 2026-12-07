import { getJobCoverage, PLANNABLE_STATUSES } from '../utils/notamPlanner';

const NotamCoverageBadge = ({ job, notams, tzOffset }) => {
  if (!notams || !PLANNABLE_STATUSES.includes(job.status)) return null;
  const { state } = getJobCoverage(job, notams, tzOffset);
  const styles = {
    covered: ['NOTAM', 'text-[#9cd33b] bg-[#9cd33b]/10 border-[#9cd33b]/30'],
    outside: ['Outside NOTAM', 'text-amber-400 bg-amber-500/10 border-amber-500/30'],
    none: ['No NOTAM', 'text-slate-400 bg-slate-800/80 border-slate-700'],
  }[state];
  return (
    <span className={`inline-block text-[8px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full border ${styles[1]}`}>{styles[0]}</span>
  );
};

export default NotamCoverageBadge;
