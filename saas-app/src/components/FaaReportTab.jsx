import { useMemo, useState } from 'react';
import { FileText, Printer, Navigation, Mail, ShieldCheck, History, Eye, Trash2 } from 'lucide-react';
import { Button, Card, Input } from './ui/components';
import { aircraftRegistrationKey, getKnownFlightLogLocation, normalizeAircraftRegistration } from '../utils/flightLogBackfill';

const LEGACY_LOCATION_LOOKUPS = [
  { latitude: 38.504681, longitude: -90.034945, city: 'Belleville', state: 'IL' },
  { latitude: 38.269165, longitude: -90.194817, city: 'Waterloo', state: 'IL' },
  { latitude: 38.257771, longitude: -90.217966, city: 'Waterloo', state: 'IL' },
  { latitude: 38.536701, longitude: -90.095331, city: 'Belleville', state: 'IL' },
  { latitude: 38.450153, longitude: -90.131364, city: 'Millstadt', state: 'IL' },
  { latitude: 38.444710, longitude: -90.141520, city: 'Millstadt', state: 'IL' },
  { latitude: 38.409328, longitude: -90.042058, city: 'Millstadt', state: 'IL' },
  { latitude: 38.381377, longitude: -90.222832, city: 'Waterloo', state: 'IL' },
  { latitude: 38.381309, longitude: -90.212524, city: 'Columbia', state: 'IL' },
];

const inferLegacyLocation = (latitude, longitude) => LEGACY_LOCATION_LOOKUPS.find((location) => (
  Math.abs(location.latitude - latitude) < 0.00001 && Math.abs(location.longitude - longitude) < 0.00001
));

const FaaReportTab = ({ company, fleet, certifications, reportMonth, setReportMonth, showFormalReport, setShowFormalReport, notify, logs, workOrders, faaReports = [], setFaaReports, onDelete }) => {
  const [reportSent, setReportSent] = useState(false);
  const [archivedReport, setArchivedReport] = useState(null);

  const monthlyLogs = useMemo(() => {
    if (!reportMonth) return [];
    return logs.filter((log) => String(log.date || '').startsWith(reportMonth));
  }, [logs, reportMonth]);

  const reportData = useMemo(() => {
    const aircraftByRegistration = new Map(fleet.map((aircraft) => [aircraftRegistrationKey(aircraft.id), aircraft]));
    const getMinutes = (log) => {
      const recordedMinutes = Number(log.flightTimeMinutes);
      if (Number.isFinite(recordedMinutes) && recordedMinutes >= 0) return recordedMinutes;
      const recordedValue = Number(log.flightTimeValue);
      return Number.isFinite(recordedValue) ? recordedValue * (log.flightTimeUnit === 'Minutes' ? 1 : 60) : null;
    };
    const coordinateText = (log) => {
      const latitude = Number(log.finalLat);
      const longitude = Number(log.finalLon);
      return Number.isFinite(latitude) && Number.isFinite(longitude) && (latitude !== 0 || longitude !== 0)
        ? `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`
        : '';
    };
    const missing = [];
    const aircraft = new Map();
    const locations = new Map();
    const events = [];

    monthlyLogs.forEach((log) => {
      const registrations = Array.isArray(log.selectedAircraft) ? log.selectedAircraft.filter(Boolean) : [log.selectedAircraft].filter(Boolean);
      const minutes = getMinutes(log);
      const coordinates = coordinateText(log);
      const inferredLocation = getKnownFlightLogLocation(log) || inferLegacyLocation(Number(log.finalLat), Number(log.finalLon));
      const operatingCity = log.operatingCity && log.operatingCity !== 'Not reported' ? log.operatingCity : inferredLocation?.city || '';
      const operatingState = log.operatingState && log.operatingState !== 'Not reported' ? log.operatingState : inferredLocation?.state || '';
      const normalizedRegistrations = registrations.map(normalizeAircraftRegistration).filter(Boolean);
      const locationKey = [log.locationName, operatingCity, operatingState, coordinates].join('|');
      if (!registrations.length) missing.push(`${log.date || 'Undated flight'}: aircraft registration`);
      if (!log.locationName) missing.push(`${log.date || 'Undated flight'}: operating location`);
      if (!operatingCity || !operatingState) missing.push(`${log.date || 'Undated flight'}: operating city/state`);
      if (!coordinates) missing.push(`${log.date || 'Undated flight'}: latitude/longitude`);
      if (minutes === null) missing.push(`${log.date || 'Undated flight'}: flight duration`);
      if (!log.takeoffLandingDamage || log.takeoffLandingDamage === 'Not reported') missing.push(`${log.date || 'Undated flight'}: takeoff/landing damage status`);
      if (!log.equipmentMalfunction || log.equipmentMalfunction === 'Not reported') missing.push(`${log.date || 'Undated flight'}: equipment malfunction status`);
      if (log.lostLinkEventCount === '' || log.lostLinkEventCount === undefined || log.lostLinkDurationMinutes === '' || log.lostLinkDurationMinutes === undefined) missing.push(`${log.date || 'Undated flight'}: lost-link count/duration`);
      if (log.takeoffLandingDamage === 'Reported' && !log.takeoffLandingDamageDetails) missing.push(`${log.date || 'Undated flight'}: takeoff/landing damage details`);
      if (log.equipmentMalfunction === 'Reported' && (!(log.equipmentMalfunctionCategories || []).length || !log.equipmentMalfunctionDetails)) missing.push(`${log.date || 'Undated flight'}: equipment malfunction category/details`);
      if (Number(log.lostLinkEventCount) > 0 && !log.lostLinkDetails) missing.push(`${log.date || 'Undated flight'}: lost-link details`);

      if (log.locationName || log.operatingCity || coordinates) {
        const location = locations.get(locationKey) || { name: log.locationName || 'Not reported', city: operatingCity || 'Not reported', state: operatingState || 'Not reported', coordinates: coordinates || 'Not reported', flights: 0, aircraft: new Set() };
        location.flights += 1;
        normalizedRegistrations.forEach((registration) => location.aircraft.add(registration));
        locations.set(locationKey, location);
      }
      normalizedRegistrations.forEach((registration) => {
        const fleetAircraft = aircraftByRegistration.get(aircraftRegistrationKey(registration));
        if (!fleetAircraft?.model) missing.push(`${log.date || 'Undated flight'}: UAS type/model for ${registration}`);
        const item = aircraft.get(registration) || { registration, model: fleetAircraft?.model || 'Not reported', flights: 0, minutes: 0 };
        item.flights += 1;
        item.minutes += minutes || 0;
        aircraft.set(registration, item);
      });
      if (log.takeoffLandingDamage === 'Reported' || log.equipmentMalfunction === 'Reported' || Number(log.lostLinkEventCount) > 0) {
        events.push({ ...log, registrations: normalizedRegistrations, coordinates });
      }
    });

    return {
      totalHours: Array.from(aircraft.values()).reduce((sum, item) => sum + item.minutes, 0) / 60,
      fleetCount: fleet.length,
      flightCount: monthlyLogs.length,
      aircraft: Array.from(aircraft.values()),
      locations: Array.from(locations.values()).map((location) => ({ ...location, aircraft: Array.from(location.aircraft).join(', ') || 'Not reported' })),
      events,
      missing: Array.from(new Set(missing)),
      isZeroReport: monthlyLogs.length === 0,
      flightDetails: monthlyLogs,
    };
  }, [fleet, monthlyLogs]);
  const displayedReport = archivedReport?.reportData || reportData;

  const getDaysInMonth = (yyyyMonth) => {
    if (!yyyyMonth) return '';
    const [y, m] = yyyyMonth.split('-');
    const lastDay = new Date(y, m, 0).getDate();
    return `${m}/01/${y} - ${m}/${lastDay}/${y}`;
  };

  const stateCert = certifications?.find((c) => c.name === 'State Pesticide');
  const stateCertNo = stateCert ? stateCert.licenseNumber : (company.certNo || 'N/A');
  const exemptionCert = certifications?.find((c) => c.name === 'FAA 44807');
  const exemptionNo = exemptionCert ? exemptionCert.licenseNumber : (company.exemption || 'N/A');
  const part137Cert = certifications?.find((c) => c.name === 'FAA Part 137' || c.name === 'FAA Part 107');
  const part137No = part137Cert ? part137Cert.licenseNumber : (company.certNo || 'N/A');

  const emailAddress = '9-AVS-FS-AFS-700-Correspondence@faa.gov';
  const emailSubject = `Monthly UAS Operations Report - Exemption 25181 - ${reportMonth}`;
  const emailBody = `To whom it may concern,\n\nPlease find attached the monthly UAS operations report for Volitix Ag, LLC under Exemption No. 25181 for ${reportMonth}.\n\nThank you,\n${company.supervisor || 'Volitix Ag, LLC'}`;
  const mailtoLink = `mailto:${emailAddress}?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`;
  const gmailLink = `https://mail.google.com/mail/?view=cm&fs=1&to=${emailAddress}&su=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(emailBody)}`;

  const handlePrint = async () => {
    const element = document.getElementById('faa-report-content');
    if (!element) {
      notify('Generate the report before saving the PDF.', 'error');
      return;
    }

    const filename = `FAA_Report_${String(company.name || 'Volitix_Ag').replace(/[^a-z0-9]+/gi, '_')}_${reportMonth}.pdf`;

    try {
      const html2pdfModule = await import('html2pdf.js');
      const html2pdf = html2pdfModule.default || html2pdfModule;
      await html2pdf().set({
        margin: 0.5,
        filename,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: { scale: 2, useCORS: true },
        jsPDF: { unit: 'in', format: 'letter', orientation: 'portrait' }
      }).from(element).save();
      notify('FAA report PDF downloaded.', 'success');
    } catch (error) {
      console.error('FAA report PDF generation failed:', error);
      notify('Unable to save the FAA report as a PDF.', 'error');
    }
  };

  const sendFaaReport = () => {
    setReportSent(true);
    setShowFormalReport(true);
    notify('FAA report queued for submission.', 'success');
  };

  const archiveReportToVault = () => {
    if (!reportMonth) {
      notify('Select a report month first.', 'error');
      return;
    }

    if (!reportData.isZeroReport && reportData.missing.length > 0) {
      notify('Complete the COA reporting fields on each mission before filing.', 'error');
      return;
    }

    const archived = {
      id: `faa-${Date.now()}`,
      month: reportMonth,
      companyName: company.name,
      exemptionNumber: exemptionNo,
      reportDestination: emailAddress,
      reportData,
      filedAt: new Date().toISOString(),
      status: 'Prepared'
    };

    if (typeof setFaaReports === 'function') {
      setFaaReports((prev) => [archived, ...prev.filter((r) => r.month !== reportMonth)]);
    }
    notify('Report Saved to Vault.', 'success');
  };

  return (
    <div className="space-y-8 animate-fade-in min-w-0">
      <Card className="flex flex-col md:flex-row justify-between items-start md:items-center gap-6 !p-6 border-[#9cd33b]/20">
        <div className="flex items-center gap-5 min-w-0 flex-1">
          <div className="p-4 bg-gradient-to-br from-[#9cd33b]/20 to-[#9cd33b]/5 border border-[#9cd33b]/30 rounded-[1.5rem] text-[#9cd33b] shrink-0 shadow-[0_0_15px_rgba(156,211,59,0.15)]">
            <ShieldCheck size={28} />
          </div>
          <div className="min-w-0">
            <h2 className="text-xl font-black uppercase tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-slate-100 to-slate-400 truncate">FAA Reporting</h2>
            <p className="text-[10px] text-[#9cd33b] font-black uppercase tracking-widest mt-1 truncate">Generate monthly compliance summaries</p>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row w-full md:w-auto gap-3">
          <Input type="month" value={reportMonth} onChange={(e) => { setArchivedReport(null); setReportMonth(e.target.value); }} className="sm:w-auto" />
          <Button onClick={() => { setArchivedReport(null); setShowFormalReport(!showFormalReport); }} className="w-full md:w-auto">
            <FileText size={16} /> {showFormalReport ? 'Close Preview' : 'Generate Report'}
          </Button>
          <Button onClick={sendFaaReport} className="w-full md:w-auto">
            <Navigation size={16} /> Submit Monthly Report
          </Button>
        </div>
      </Card>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <Card className="space-y-4">
          <h3 className="text-[10px] uppercase tracking-widest text-slate-400 font-black">Report Summary</h3>
          <div className="grid gap-4">
            <div className="rounded-3xl p-4 bg-slate-950 border border-slate-800">
              <p className="text-[10px] uppercase tracking-widest text-slate-500">Report Month</p>
              <p className="text-2xl font-black text-slate-100 mt-3">{reportMonth || 'N/A'}</p>
            </div>
            <div className="rounded-3xl p-4 bg-slate-950 border border-slate-800">
              <p className="text-[10px] uppercase tracking-widest text-slate-500">Active Fleet</p>
              <p className="text-3xl font-black text-slate-100">{reportData.fleetCount}</p>
            </div>
            <div className="rounded-3xl p-4 bg-slate-950 border border-slate-800">
              <p className="text-[10px] uppercase tracking-widest text-slate-500">Operational Hours</p>
              <p className="text-3xl font-black text-blue-400">{reportData.totalHours.toFixed(1)}</p>
            </div>
          </div>
        </Card>

        <Card className="xl:col-span-2 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm uppercase tracking-[0.21em] text-[#9cd33b] font-black">Command Compliance</h3>
              <p className="text-[10px] text-slate-500 mt-2">FAA regulatory overview and monthly output.</p>
            </div>
            <div className="text-xs text-slate-500 uppercase tracking-[0.24em] font-black">{company.name}</div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-3xl p-4 bg-slate-950 border border-slate-800">
              <p className="text-[9px] uppercase tracking-widest text-slate-500">Supervisor</p>
              <p className="mt-3 text-sm font-black text-slate-100">{company.supervisor}</p>
            </div>
            <div className="rounded-3xl p-4 bg-slate-950 border border-slate-800">
              <p className="text-[9px] uppercase tracking-widest text-slate-500">Cert Number</p>
              <p className="mt-3 text-sm font-black text-slate-100">{company.certNo}</p>
            </div>
            <div className="rounded-3xl p-4 bg-slate-950 border border-slate-800">
              <p className="text-[9px] uppercase tracking-widest text-slate-500">FAA Exemption</p>
              <p className="mt-3 text-sm font-black text-slate-100">{company.exemption}</p>
            </div>
          </div>

          {showFormalReport && (
            <div id="faa-report-content" className="bg-white text-black p-8 md:p-12 rounded-[2rem] shadow-2xl space-y-8 font-sans overflow-x-auto print:p-0 print:shadow-none print:border-none print:w-full print:m-0">
              <div data-html2canvas-ignore="true" className="flex flex-col sm:flex-row justify-end items-center gap-3 print:hidden mb-8 border-b border-slate-200 pb-8">
                <span className="text-[10px] text-slate-500 font-bold uppercase tracking-widest mr-auto hidden sm:block mt-2">Step 1: Save as PDF. Step 2: Send & Attach.</span>
                <Button onClick={handlePrint} className="bg-slate-800 text-white hover:bg-slate-700 py-3">
                  <Printer size={16} /> Save as PDF
                </Button>
                <a href={mailtoLink} className="px-5 py-3 rounded-2xl font-black uppercase text-[11px] tracking-widest transition-all flex items-center justify-center gap-2 shadow-lg bg-blue-600 text-white hover:bg-blue-700 active:scale-[0.98] no-underline">
                  <Mail size={16} /> Send via Mailto
                </a>
                <a href={gmailLink} target="_blank" rel="noopener noreferrer" className="px-5 py-3 rounded-2xl font-black uppercase text-[11px] tracking-widest transition-all flex items-center justify-center gap-2 shadow-lg bg-red-600 text-white hover:bg-red-700 active:scale-[0.98] no-underline">
                  <Navigation size={16} /> Send via Gmail
                </a>
              </div>

              <div className="text-center md:text-left border-b-2 border-black pb-6">
                <h1 className="text-3xl md:text-4xl font-bold uppercase tracking-tight text-black">Monthly UAS Operations Report</h1>
                <p className="text-lg font-medium text-black mt-1">Period: {reportMonth} ({getDaysInMonth(reportMonth)})</p>
                <p className="text-sm text-black mt-1">Blanket COA Special Provision F.2 | Exemption No. 25181</p>
              </div>

              <section className="space-y-4">
                <h2 className="text-xl font-bold text-black border-b border-gray-300 pb-1">Report Identification</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2 text-sm">
                  <div className="grid grid-cols-2 border-b border-gray-100 py-2"><span className="font-bold">Proponent</span><span>Volitix Ag, LLC</span></div>
                  <div className="grid grid-cols-2 border-b border-gray-100 py-2"><span className="font-bold">Exemption Number</span><span>25181</span></div>
                  <div className="grid grid-cols-2 border-b border-gray-100 py-2"><span className="font-bold">Reporting Period</span><span>{getDaysInMonth(reportMonth)}</span></div>
                  <div className="grid grid-cols-2 border-b border-gray-100 py-2"><span className="font-bold">Submission Address</span><span className="break-all">{emailAddress}</span></div>
                </div>
              </section>

              {displayedReport.isZeroReport ? <section className="border border-black p-4 text-sm"><h2 className="font-bold">Negative Report</h2><p className="mt-2">No UAS operations were conducted during this reporting period.</p></section> : <>
                <section className="space-y-4 pt-4">
                  <h2 className="text-xl font-bold text-black border-b border-gray-300 pb-1">UAS Operations by Aircraft</h2>
                  <table className="w-full text-sm text-left border-collapse border border-black"><thead className="bg-gray-100"><tr><th className="p-2 border border-black">Registration</th><th className="p-2 border border-black">UAS Type / Model</th><th className="p-2 border border-black">Flights</th><th className="p-2 border border-black">Operation Hours</th></tr></thead><tbody>{displayedReport.aircraft.map((aircraft) => <tr key={aircraft.registration}><td className="p-2 border border-black">{aircraft.registration}</td><td className="p-2 border border-black">{aircraft.model}</td><td className="p-2 border border-black">{aircraft.flights}</td><td className="p-2 border border-black">{(aircraft.minutes / 60).toFixed(2)}</td></tr>)}</tbody></table>
                </section>
                <section className="space-y-4 pt-4">
                  <h2 className="text-xl font-bold text-black border-b border-gray-300 pb-1">Operating Locations</h2>
                  <table className="w-full text-sm text-left border-collapse border border-black"><thead className="bg-gray-100"><tr><th className="p-2 border border-black">Location</th><th className="p-2 border border-black">City, State</th><th className="p-2 border border-black">Latitude, Longitude</th><th className="p-2 border border-black">Flights</th><th className="p-2 border border-black">Aircraft</th></tr></thead><tbody>{displayedReport.locations.map((location, index) => <tr key={`${location.name}-${index}`}><td className="p-2 border border-black">{location.name}</td><td className="p-2 border border-black">{location.city}, {location.state}</td><td className="p-2 border border-black font-mono text-xs">{location.coordinates}</td><td className="p-2 border border-black">{location.flights}</td><td className="p-2 border border-black">{location.aircraft}</td></tr>)}</tbody></table>
                </section>
              </>}

              <section className="space-y-4 pt-6">
                <h2 className="text-xl font-bold text-black border-b border-gray-300 pb-1">Damage, Malfunction, and Lost-Link Events</h2>
                {displayedReport.isZeroReport || displayedReport.events.length === 0 ? <p className="text-sm">No reported damage, equipment malfunction, or lost-link events.</p> : <table className="w-full text-sm text-left border-collapse border border-black"><thead className="bg-gray-100"><tr><th className="p-2 border border-black">Date / Aircraft</th><th className="p-2 border border-black">Takeoff / Landing Damage</th><th className="p-2 border border-black">Equipment Malfunction</th><th className="p-2 border border-black">Lost Link</th></tr></thead><tbody>{displayedReport.events.map((event) => <tr key={event.id}><td className="p-2 border border-black">{event.date}<br />{event.registrations.join(', ')}</td><td className="p-2 border border-black">{event.takeoffLandingDamage === 'Reported' ? event.takeoffLandingDamageDetails : 'None'}</td><td className="p-2 border border-black">{event.equipmentMalfunction === 'Reported' ? `${(event.equipmentMalfunctionCategories || []).join(', ')}: ${event.equipmentMalfunctionDetails}` : 'None'}</td><td className="p-2 border border-black">{Number(event.lostLinkEventCount) > 0 ? `${event.lostLinkEventCount} event(s), ${event.lostLinkDurationMinutes} min: ${event.lostLinkDetails}` : 'None'}</td></tr>)}</tbody></table>}
              </section>

              {!displayedReport.isZeroReport && displayedReport.missing.length > 0 && (
                <section data-html2canvas-ignore="true" className="border-2 border-red-700 p-4 text-sm break-inside-avoid"><h2 className="font-bold text-red-800">Incomplete COA Reporting Data</h2><p className="mt-1">Complete these internal draft fields before filing. This checklist is not included in the saved PDF.</p><ul className="list-disc pl-5 mt-2">{displayedReport.missing.map((item) => <li key={item}>{item}</li>)}</ul></section>
              )}
              <section className="space-y-4 pt-4">
                <h2 className="text-xl font-bold text-black border-b border-gray-300 pb-1">Operational Detail Appendix</h2>
                <table className="w-full text-xs text-left border-collapse border border-black"><thead className="bg-gray-100"><tr><th className="p-1.5 border border-black">Date / Time / PIC</th><th className="p-1.5 border border-black">Field / Crop</th><th className="p-1.5 border border-black">Product / Acres</th><th className="p-1.5 border border-black">Weather</th></tr></thead><tbody>{displayedReport.flightDetails.map((log) => <tr key={log.id}><td className="p-1.5 border border-black">{log.date}<br />{log.startTime && log.endTime ? `${log.startTime} - ${log.endTime}` : 'Time not reported'}<br />{log.picName || log.picUsername || 'Not reported'}</td><td className="p-1.5 border border-black">{log.locationName || 'Not reported'}<br />{log.whatWasTreated || 'Not reported'}</td><td className="p-1.5 border border-black">{log.chemical || 'Not reported'}<br />{log.treatedAcreage || log.totalAcreage || 'Not reported'} ac</td><td className="p-1.5 border border-black">{[log.windSpeed && `${log.windSpeed} mph ${log.windDirection || ''}`, log.temp && `${log.temp} ${log.tempUnit || 'F'}`, log.humidity && `${log.humidity}% RH`].filter(Boolean).join(' / ') || 'Not reported'}</td></tr>)}</tbody></table>
              </section>
            </div>
          )}
        </Card>
      </div>

      {!showFormalReport && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <Card className="flex flex-col items-start text-left space-y-6 min-w-0">
            <ShieldCheck size={56} className="text-[#9cd33b] opacity-50 shrink-0" />
            <Button className="w-full py-5 text-sm" onClick={archiveReportToVault}>
              Archive Report to Vault
            </Button>
          </Card>

          <Card>
            <div className="flex items-center gap-3 text-[#9cd33b] font-black uppercase text-xs tracking-widest border-b border-slate-800 pb-6 mb-6">
              <History size={18} className="shrink-0" />
              <span className="truncate">Archived FAA Reports</span>
            </div>
            <div className="bg-slate-950 rounded-[2rem] border border-slate-800 overflow-hidden">
              <table className="w-full text-left text-[11px] min-w-[600px]">
                <thead className="bg-slate-900/50 text-slate-400 uppercase text-[9px] font-black tracking-widest border-b border-slate-800">
                  <tr>
                    <th className="p-5">Report Period</th>
                    <th className="p-5">Archived On</th>
                    <th className="p-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {(!faaReports || faaReports.length === 0) && (
                    <tr>
                      <td colSpan="3" className="p-8 text-center text-slate-500 font-bold uppercase tracking-widest text-[10px]">
                        No reports archived yet.
                      </td>
                    </tr>
                  )}
                  {(faaReports || []).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-800/20">
                      <td className="p-5 font-black text-slate-200 text-sm">{r.month}</td>
                      <td className="p-5 text-slate-400 font-mono text-[10px]">
                        {new Date(r.filedAt).toLocaleDateString()} at {new Date(r.filedAt).toLocaleTimeString()}
                      </td>
                      <td className="p-5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-6">
                          <button
                            onClick={() => { setArchivedReport(r); setReportMonth(r.month); setShowFormalReport(true); }}
                            className="text-blue-500 hover:text-blue-400 flex items-center gap-2 font-black uppercase tracking-widest text-[10px]"
                          >
                            <Eye size={14} /> View
                          </button>
                          <button
                            onClick={() => {
                              if (!window.confirm('Are you sure you want to delete this FAA report? This cannot be undone.')) return;
                              if (typeof onDelete === 'function') onDelete('faa_reports', r.id);
                              else if (typeof setFaaReports === 'function') setFaaReports((prev) => prev.filter((item) => item.id !== r.id));
                            }}
                            className="text-red-500 hover:text-red-400"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
};

export default FaaReportTab;

