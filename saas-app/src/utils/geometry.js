// Shared geometry utilities for field mapping and area calculations

// Total acres for a work order; older records only store acres per field.
export const getJobAcres = (job) => {
  const top = parseFloat(job?.acres);
  if (Number.isFinite(top) && top > 0) return top;
  const fieldSum = (Array.isArray(job?.fields) ? job.fields : []).reduce((s, f) => s + (parseFloat(f?.acres) || 0), 0);
  return fieldSum || (Number.isFinite(top) ? top : 0);
};

// Haversine distance in meters between two [lat,lon] pairs
export const haversineDist = ([lat1, lon1], [lat2, lon2]) => {
  const R = 6371000;
  const toRad = (d) => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// Shoelace formula for polygon area in sq meters from [lat,lon] points
export const polygonAreaSqM = (pts) => {
  if (pts.length < 3) return 0;
  // Project to approximate meters using center latitude
  const avgLat = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.cos(avgLat * Math.PI / 180);
  const projected = pts.map(([lat, lon]) => [(lon - pts[0][1]) * mPerDegLon, (lat - pts[0][0]) * mPerDegLat]);
  let area = 0;
  for (let i = 0; i < projected.length; i++) {
    const j = (i + 1) % projected.length;
    area += projected[i][0] * projected[j][1];
    area -= projected[j][0] * projected[i][1];
  }
  return Math.abs(area) / 2;
};

// Extract each polygon's [lat,lon] point list from a KML string with one or more <coordinates> blocks
export const parseKmlPolygons = (kmlData) => {
  if (!kmlData || typeof kmlData !== 'string') return [];
  const blocks = [...kmlData.matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/gi)];
  return blocks
    .map((m) => (m[1] || '').trim().split(/\s+/).map((pair) => {
      const [lonS, latS] = pair.split(',');
      const lat = parseFloat(latS);
      const lon = parseFloat(lonS);
      return (!Number.isNaN(lat) && !Number.isNaN(lon)) ? [lat, lon] : null;
    }).filter(Boolean))
    .filter((pts) => pts.length >= 3);
};

const wrapPolygonAsKml = (pts) => {
  const coordStr = pts.map(([lat, lon]) => `${lon},${lat},0`).join(' ');
  return `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>${coordStr}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`;
};

// If a field's KML contains multiple polygons (e.g. one file covering several fields),
// split it into one field entry per polygon so each can be logged/combined independently.
export const splitMultiPolygonField = (field) => {
  const polygons = parseKmlPolygons(field?.kmlData);
  if (polygons.length <= 1) return [field];
  return polygons.map((pts, idx) => {
    const acres = polygonAreaSqM(pts) * 0.000247105;
    const centerLat = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const centerLon = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const baseId = field.id || field._fid || 'field';
    return {
      ...field,
      id: `${baseId}-poly-${idx + 1}`,
      _fid: `${baseId}-poly-${idx + 1}`,
      name: `${field.name || 'Field'} - ${idx + 1}`,
      acres: acres.toFixed(2),
      kmlData: wrapPolygonAsKml(pts),
      kmlFileName: field.kmlFileName ? `${field.kmlFileName} (${idx + 1})` : `Field ${idx + 1}`,
      finalLat: centerLat.toFixed(6),
      finalLon: centerLon.toFixed(6),
      latDec: Math.abs(centerLat).toFixed(6),
      lonDec: Math.abs(centerLon).toFixed(6),
    };
  });
};

