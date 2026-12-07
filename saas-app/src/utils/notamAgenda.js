import { planBubblesFromRoutes, getJobCoverage, PLANNABLE_STATUSES } from './notamPlanner';

// The blanket COA asks for the NOTAM no more than 72 h and no less than 24 h before each operation.
export const FILE_OPENS_HOURS = 72;
export const FILE_DEADLINE_HOURS = 24;

export const getFilingWindow = (startUtc, now = new Date()) => {
  const hoursOut = (startUtc.getTime() - now.getTime()) / 3600000;
  const opensAt = new Date(startUtc.getTime() - FILE_OPENS_HOURS * 3600000);
  const deadline = new Date(startUtc.getTime() - FILE_DEADLINE_HOURS * 3600000);
  const state = hoursOut > FILE_OPENS_HOURS ? 'early' : hoursOut >= FILE_DEADLINE_HOURS ? 'open' : 'late';
  return { state, opensAt, deadline, hoursOut };
};

export const FILING_LABELS = {
  early: 'Too early to file',
  open: 'File now',
  late: 'Under 24 h: past the filing window',
};

const isDone = (job) => job.status === 'Completed' || job.status === 'Cancelled';

// Upcoming days that need NOTAMs, plus NOTAMs whose jobs are all finished (to cancel).
export const getNotamAgenda = (workOrders, notams, tzOffsetHours, now = new Date(), days = 4) => {
  const rows = [];
  for (let i = 0; i < days; i++) {
    const date = new Date(now.getTime() + i * 86400000).toLocaleDateString('en-CA');
    const scheduled = workOrders.filter((w) => PLANNABLE_STATUSES.includes(w.status) && w.date === date);
    if (scheduled.length === 0) continue;
    const { bubbles, unrouted } = planBubblesFromRoutes(workOrders, date);
    const pending = bubbles.filter((b) => b.jobs.some((j) => getJobCoverage(j, notams, tzOffsetHours).state !== 'covered'));
    const earliest = bubbles.length > 0 ? new Date(Math.min(...bubbles.map((b) => b.startUtc.getTime()))) : null;
    rows.push({
      date,
      jobCount: scheduled.length,
      unroutedCount: unrouted.length,
      bubbleCount: bubbles.length,
      pendingCount: pending.length,
      window: earliest ? getFilingWindow(earliest, now) : null,
    });
  }

  const byId = new Map(workOrders.map((w) => [w.id, w]));
  const toCancel = (notams || []).filter((n) => {
    if (n.status === 'Cancelled' || !Array.isArray(n.workOrderIds) || n.workOrderIds.length === 0) return false;
    if (!n.windowEndUtc || new Date(n.windowEndUtc) <= now) return false;
    const jobs = n.workOrderIds.map((id) => byId.get(id));
    return jobs.every((j) => j && isDone(j));
  });

  return { rows, toCancel };
};
