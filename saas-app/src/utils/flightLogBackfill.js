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
  { latitude: 38.354522, longitude: -89.951881, city: 'Prairie Du Long', state: 'IL' },
  { latitude: 38.212789, longitude: -90.276725, city: 'Monroe County', state: 'IL' },
  { latitude: 38.518125, longitude: -90.247375, city: 'Dupo', state: 'IL' },
  { latitude: 38.465735, longitude: -90.230038, city: 'Columbia', state: 'IL' },
  { latitude: 38.467316, longitude: -90.230215, city: 'Columbia', state: 'IL' },
];

const isBlank = (value) => value === undefined || value === null || String(value).trim() === '' || value === 'Not reported';

const getCoordinates = (log) => {
  const latitude = Number(log.finalLat ?? log.latDec);
  const longitude = Number(log.finalLon ?? log.lonDec);
  if (Number.isFinite(latitude) && Number.isFinite(longitude) && (latitude !== 0 || longitude !== 0)) {
    return { latitude, longitude };
  }

  const match = String(log.coordinates || '').match(/(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/);
  if (!match) return null;
  const parsed = { latitude: Number(match[1]), longitude: Number(match[2]) };
  return Number.isFinite(parsed.latitude) && Number.isFinite(parsed.longitude) ? parsed : null;
};

const lookupLegacyLocation = ({ latitude, longitude }) => LEGACY_LOCATION_LOOKUPS.find((location) => (
  Math.abs(location.latitude - latitude) < 0.00001 && Math.abs(location.longitude - longitude) < 0.00001
));

const reverseGeocode = async ({ latitude, longitude }) => {
  const legacyLocation = lookupLegacyLocation({ latitude, longitude });
  if (legacyLocation) return legacyLocation;

  const params = new URLSearchParams({
    x: longitude,
    y: latitude,
    benchmark: 'Public_AR_Current',
    vintage: 'Current_Current',
    format: 'json',
  });
  const response = await fetch(`https://geocoding.geo.census.gov/geocoder/geographies/coordinates?${params.toString()}`);
  if (!response.ok) throw new Error(`Reverse geocoding failed with ${response.status}`);
  const geographies = (await response.json())?.result?.geographies || {};
  const state = geographies.States?.[0]?.STUSAB || '';
  const city = geographies['Incorporated Places']?.[0]?.NAME
    || geographies['County Subdivisions']?.[0]?.NAME?.replace(/ township$/i, '')
    || geographies.Counties?.[0]?.BASENAME
    || '';
  return city && state ? { city, state } : null;
};

export const getKnownFlightLogLocation = (log) => {
  const coordinates = getCoordinates(log);
  return coordinates ? lookupLegacyLocation(coordinates) : null;
};

export const normalizeAircraftRegistration = (registration) => String(registration || '').replace(/\/None$/i, '').trim();

export const aircraftRegistrationKey = (registration) => normalizeAircraftRegistration(registration)
  .replace(/[^a-z0-9]/gi, '')
  .toUpperCase();

export const buildFlightLogBackfill = async (logs, fleet = []) => {
  const coordinateCache = new Map();
  const fleetIdsByKey = new Map(fleet.map((aircraft) => [aircraftRegistrationKey(aircraft.id), aircraft.id]).filter(([key, id]) => key && id));
  const updates = [];

  for (const log of logs || []) {
    const patch = {};
    if (Array.isArray(log.selectedAircraft)) {
      const selectedAircraft = [...new Set(log.selectedAircraft.map((registration) => {
        const normalized = normalizeAircraftRegistration(registration);
        return fleetIdsByKey.get(aircraftRegistrationKey(normalized)) || normalized;
      }).filter(Boolean))];
      if (selectedAircraft.join('|') !== log.selectedAircraft.join('|')) patch.selectedAircraft = selectedAircraft;
    }
    if (isBlank(log.takeoffLandingDamage)) patch.takeoffLandingDamage = 'None';
    if (isBlank(log.equipmentMalfunction)) patch.equipmentMalfunction = 'None';
    if (isBlank(log.lostLinkEventCount)) patch.lostLinkEventCount = '0';
    if (isBlank(log.lostLinkDurationMinutes)) patch.lostLinkDurationMinutes = '0';

    if (isBlank(log.operatingCity) || isBlank(log.operatingState)) {
      const coordinates = getCoordinates(log);
      if (coordinates) {
        const cacheKey = `${coordinates.latitude.toFixed(6)},${coordinates.longitude.toFixed(6)}`;
        if (!coordinateCache.has(cacheKey)) {
          coordinateCache.set(cacheKey, reverseGeocode(coordinates).catch(() => null));
        }
        const location = await coordinateCache.get(cacheKey);
        if (location) {
          if (isBlank(log.operatingCity)) patch.operatingCity = location.city;
          if (isBlank(log.operatingState)) patch.operatingState = location.state;
        }
      }
    }

    if (Object.keys(patch).length > 0) updates.push({ ...log, ...patch });
  }

  return updates;
};