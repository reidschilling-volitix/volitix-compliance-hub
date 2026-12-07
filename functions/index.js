const functions = require('firebase-functions');
const { onRequest } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const Stripe = require('stripe');
const { COUNTY_PARCELS, STATE_PARCELS } = require('./countyParcels');

admin.initializeApp();

const APP_ARTIFACT_ID = process.env.APP_ARTIFACT_ID || 'aviation-compliance-hub';
const ALLOWED_ORIGINS = ['http://localhost:5173', 'https://localhost:5173'];
const stripeSecretBindings = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'];

const getStripe = () => {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error('Stripe secret key is not configured.');
  }
  return new Stripe(key);
};

const getBasePriceId = () => {
  return (
    process.env.STRIPE_PRICE_BASE ||
    process.env.STRIPE_PRICE_STARTER ||
    ''
  );
};

const getAddonDronePriceId = () => {
  return (
    process.env.STRIPE_PRICE_ADDON_DRONE ||
    ''
  );
};

const getWebhookSecret = () => {
  return process.env.STRIPE_WEBHOOK_SECRET || '';
};

const subscriptionDocRef = (tenantId) => admin
  .firestore()
  .doc(`artifacts/${APP_ARTIFACT_ID}/public/data/saas_subscriptions/${tenantId}`);

const subscriptionCollectionRef = () => admin
  .firestore()
  .collection(`artifacts/${APP_ARTIFACT_ID}/public/data/saas_subscriptions`);

const readTenantIdFromObject = (obj) => {
  const fromMetadata = String(obj?.metadata?.tenantId || '').trim();
  if (fromMetadata) return fromMetadata;
  const fromClientReference = String(obj?.client_reference_id || '').trim();
  if (fromClientReference) return fromClientReference;
  return '';
};

const fetchCustomerById = async (stripe, customerId) => {
  const id = String(customerId || '').trim();
  if (!id) return null;
  try {
    return await stripe.customers.retrieve(id);
  } catch (_err) {
    return null;
  }
};

const findTenantIdByStripeCustomerId = async (customerId) => {
  const id = String(customerId || '').trim();
  if (!id) return '';

  const snap = await subscriptionCollectionRef()
    .where('stripeCustomerId', '==', id)
    .limit(1)
    .get();

  if (snap.empty) return '';

  const docSnap = snap.docs[0];
  const data = docSnap.data() || {};
  return String(data.tenantId || docSnap.id || '').trim();
};

const resolveTenantIdForStripeObject = async ({ stripe, obj, customerId }) => {
  const direct = readTenantIdFromObject(obj);
  if (direct) return direct;

  const normalizedCustomerId = String(customerId || obj?.customer || '').trim();
  if (normalizedCustomerId) {
    const customer = await fetchCustomerById(stripe, normalizedCustomerId);
    const fromCustomerMetadata = String(customer?.metadata?.tenantId || '').trim();
    if (fromCustomerMetadata) return fromCustomerMetadata;

    const fromSubscriptions = await findTenantIdByStripeCustomerId(normalizedCustomerId);
    if (fromSubscriptions) return fromSubscriptions;
  }

  return '';
};

const toIsoFromUnix = (value) => {
  const unix = Number(value);
  if (!Number.isFinite(unix) || unix <= 0) return '';
  return new Date(unix * 1000).toISOString();
};

const calculateExtraDroneQty = (subscription) => {
  const items = subscription?.items?.data || [];
  if (!Array.isArray(items) || items.length === 0) return 0;

  const addonPriceId = getAddonDronePriceId();
  if (addonPriceId) {
    const addonLine = items.find((item) => item?.price?.id === addonPriceId);
    const qty = Number(addonLine?.quantity || 0);
    return Number.isFinite(qty) && qty > 0 ? Math.floor(qty) : 0;
  }

  const basePriceId = getBasePriceId();
  if (!basePriceId) return 0;

  const nonBaseQty = items
    .filter((item) => item?.price?.id !== basePriceId)
    .reduce((total, item) => total + (Number(item?.quantity || 0) || 0), 0);
  return Math.max(0, Math.floor(nonBaseQty));
};

const syncSubscriptionToFirestore = async ({ tenantId, subscription, customer, stripeCustomerId }) => {
  const resolvedTenantId = String(tenantId || '').trim();
  if (!resolvedTenantId) return;

  const ref = subscriptionDocRef(resolvedTenantId);
  const existingSnap = await ref.get();
  const existing = existingSnap.exists ? existingSnap.data() || {} : {};

  const extraDrones = calculateExtraDroneQty(subscription);
  const includedDrones = 2;
  const nextStripeCustomerId = String(
    stripeCustomerId || customer?.id || subscription?.customer || existing.stripeCustomerId || ''
  ).trim();
  const billingEmail = String(customer?.email || existing.billingEmail || '').trim();

  await ref.set(
    {
      tenantId: resolvedTenantId,
      plan: 'base',
      pricingModel: 'base-2-plus-10-per-extra-drone',
      status: String(subscription?.status || existing.status || 'trialing'),
      billingEmail,
      stripeCustomerId: nextStripeCustomerId,
      stripeSubscriptionId: String(subscription?.id || existing.stripeSubscriptionId || '').trim(),
      includedDrones,
      extraDrones,
      droneCount: includedDrones + extraDrones,
      cancelAtPeriodEnd: Boolean(subscription?.cancel_at_period_end),
      currentPeriodStart: toIsoFromUnix(subscription?.current_period_start),
      currentPeriodEnd: toIsoFromUnix(subscription?.current_period_end),
      canceledAt: toIsoFromUnix(subscription?.canceled_at),
      endedAt: toIsoFromUnix(subscription?.ended_at),
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );
};

const syncBySubscriptionId = async ({ stripe, subscriptionId, tenantIdHint, customerIdHint }) => {
  const id = String(subscriptionId || '').trim();
  if (!id) return;

  const subscription = await stripe.subscriptions.retrieve(id);
  const customerId = String(customerIdHint || subscription?.customer || '').trim();
  const customer = await fetchCustomerById(stripe, customerId);

  const tenantId = String(tenantIdHint || '').trim() || await resolveTenantIdForStripeObject({
    stripe,
    obj: subscription,
    customerId,
  });

  if (!tenantId) return;

  await syncSubscriptionToFirestore({
    tenantId,
    subscription,
    customer,
    stripeCustomerId: customerId,
  });
};

const processStripeWebhookEvent = async ({ stripe, event }) => {
  const type = String(event?.type || '');
  const obj = event?.data?.object || {};

  if (type === 'checkout.session.completed') {
    await syncBySubscriptionId({
      stripe,
      subscriptionId: obj?.subscription,
      tenantIdHint: readTenantIdFromObject(obj),
      customerIdHint: obj?.customer,
    });
    return;
  }

  if (
    type === 'customer.subscription.created' ||
    type === 'customer.subscription.updated' ||
    type === 'customer.subscription.deleted'
  ) {
    await syncBySubscriptionId({
      stripe,
      subscriptionId: obj?.id,
      tenantIdHint: readTenantIdFromObject(obj),
      customerIdHint: obj?.customer,
    });
    return;
  }

  if (type === 'invoice.payment_succeeded' || type === 'invoice.payment_failed') {
    await syncBySubscriptionId({
      stripe,
      subscriptionId: obj?.subscription,
      customerIdHint: obj?.customer,
    });
  }
};

const setCors = (req, res) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
  } else {
    res.set('Access-Control-Allow-Origin', '*');
  }
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
};

const requirePost = (req, res) => {
  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return false;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return false;
  }
  return true;
};

const parseBearerToken = (req) => {
  const authHeader = String(req.headers.authorization || '');
  if (!authHeader.startsWith('Bearer ')) return '';
  return authHeader.slice('Bearer '.length).trim();
};

const getUserAndTenant = async (req) => {
  const token = parseBearerToken(req);
  if (!token) {
    throw new Error('Missing auth token');
  }

  const decoded = await admin.auth().verifyIdToken(token);
  const profileRef = admin
    .firestore()
    .doc(`artifacts/${APP_ARTIFACT_ID}/public/data/saas_users/${decoded.uid}`);
  const profileSnap = await profileRef.get();
  if (!profileSnap.exists) {
    throw new Error('User profile not found');
  }
  const profile = profileSnap.data() || {};
  const tenantId = String(profile.tenantId || '').trim();
  if (!tenantId) {
    throw new Error('User tenant is missing');
  }

  return {
    uid: decoded.uid,
    email: decoded.email || profile.email || '',
    role: profile.role || '',
    tenantId,
  };
};

const loadOrCreateStripeCustomer = async ({ stripe, tenantId, email }) => {
  const subRef = admin
    .firestore()
    .doc(`artifacts/${APP_ARTIFACT_ID}/public/data/saas_subscriptions/${tenantId}`);
  const subSnap = await subRef.get();
  const subData = subSnap.exists ? subSnap.data() || {} : {};

  if (subData.stripeCustomerId) {
    return { stripeCustomerId: subData.stripeCustomerId, subRef };
  }

  const customer = await stripe.customers.create({
    email: email || undefined,
    metadata: { tenantId },
  });

  await subRef.set(
    {
      tenantId,
      stripeCustomerId: customer.id,
      billingEmail: email || '',
      updatedAt: new Date().toISOString(),
      createdAt: subData.createdAt || new Date().toISOString(),
      plan: subData.plan || 'starter',
      status: subData.status || 'trialing',
    },
    { merge: true }
  );

  return { stripeCustomerId: customer.id, subRef };
};

exports.createStripeCheckoutSession = onRequest({ secrets: stripeSecretBindings }, async (req, res) => {
  setCors(req, res);
  if (!requirePost(req, res)) return;

  try {
    const stripe = getStripe();
    const user = await getUserAndTenant(req);
    if (user.role !== 'Manager') {
      return res.status(403).json({ error: 'Only managers can manage billing.' });
    }

    const tenantId = String(req.body?.tenantId || '').trim();
    if (!tenantId || tenantId !== user.tenantId) {
      return res.status(403).json({ error: 'Tenant mismatch.' });
    }

    const basePriceId = getBasePriceId();
    if (!basePriceId) {
      return res.status(400).json({ error: 'No Stripe base price is configured.' });
    }

    const rawDroneCount = Number(req.body?.droneCount);
    const droneCount = Number.isFinite(rawDroneCount) && rawDroneCount > 0 ? Math.floor(rawDroneCount) : 0;
    const includedDrones = 2;
    const extraDroneQty = Math.max(0, droneCount - includedDrones);
    const addonDronePriceId = getAddonDronePriceId();

    if (extraDroneQty > 0 && !addonDronePriceId) {
      return res.status(400).json({
        error: 'Extra drone price is not configured (STRIPE_PRICE_ADDON_DRONE).',
      });
    }

    const successUrl = String(req.body?.successUrl || '').trim();
    const cancelUrl = String(req.body?.cancelUrl || '').trim();
    if (!successUrl || !cancelUrl) {
      return res.status(400).json({ error: 'successUrl and cancelUrl are required.' });
    }

    const { stripeCustomerId } = await loadOrCreateStripeCustomer({
      stripe,
      tenantId,
      email: String(req.body?.email || user.email || '').trim(),
    });

    const lineItems = [{ price: basePriceId, quantity: 1 }];
    if (extraDroneQty > 0) {
      lineItems.push({ price: addonDronePriceId, quantity: extraDroneQty });
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: stripeCustomerId,
      line_items: lineItems,
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: tenantId,
      metadata: {
        tenantId,
        requestedBy: user.uid,
        plan: 'base',
        pricingModel: 'base-2-plus-10-per-extra-drone',
        droneCount: String(droneCount),
        includedDrones: String(includedDrones),
        extraDrones: String(extraDroneQty),
      },
    });

    return res.status(200).json({ url: session.url });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to create checkout session.' });
  }
});

exports.createStripeBillingPortalSession = onRequest({ secrets: stripeSecretBindings }, async (req, res) => {
  setCors(req, res);
  if (!requirePost(req, res)) return;

  try {
    const stripe = getStripe();
    const user = await getUserAndTenant(req);
    if (user.role !== 'Manager') {
      return res.status(403).json({ error: 'Only managers can manage billing.' });
    }

    const tenantId = String(req.body?.tenantId || '').trim();
    if (!tenantId || tenantId !== user.tenantId) {
      return res.status(403).json({ error: 'Tenant mismatch.' });
    }

    const returnUrl = String(req.body?.returnUrl || '').trim();
    if (!returnUrl) {
      return res.status(400).json({ error: 'returnUrl is required.' });
    }

    const { stripeCustomerId } = await loadOrCreateStripeCustomer({
      stripe,
      tenantId,
      email: String(req.body?.email || user.email || '').trim(),
    });

    const session = await stripe.billingPortal.sessions.create({
      customer: stripeCustomerId,
      return_url: returnUrl,
    });

    return res.status(200).json({ url: session.url });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to create billing portal session.' });
  }
});

exports.handleStripeWebhook = onRequest({ secrets: stripeSecretBindings }, async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).send('Method not allowed');
  }

  const stripe = getStripe();
  const webhookSecret = getWebhookSecret();
  if (!webhookSecret) {
    return res.status(500).json({ error: 'Stripe webhook secret is not configured.' });
  }

  const signature = String(req.headers['stripe-signature'] || '').trim();
  if (!signature) {
    return res.status(400).json({ error: 'Missing Stripe signature header.' });
  }

  if (!req.rawBody) {
    return res.status(400).json({ error: 'Missing raw request body for signature verification.' });
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.rawBody, signature, webhookSecret);
  } catch (err) {
    return res.status(400).json({ error: `Webhook signature verification failed: ${err.message}` });
  }

  try {
    await processStripeWebhookEvent({ stripe, event });
    return res.status(200).json({ received: true });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to process webhook event.' });
  }
});

// ---- Field Boundary Proxy ----
// Looks up county FIPS from lat/lng via FCC API, then queries the county's
// public parcel GIS endpoint. Falls back to USDA CSB if no parcel data.

const FCC_AREA_URL = 'https://geo.fcc.gov/api/census/area';

// CSB years to cascade through (newest first)
const CSB_YEARS = [
  { year: 2022, crop: 'r22' },
  { year: 2021, crop: 'r21' },
  { year: 2020, crop: 'r20' },
];

const buildEnvelope = (lat, lng, size) =>
  `${lng - size},${lat - size},${lng + size},${lat + size}`;

// Point-in-polygon ray-cast for ArcGIS rings [[lon,lat],...]
const pointInRing = (lng, lat, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
};

// Douglas-Peucker simplification for ArcGIS rings [[lon,lat],...]
const simplifyRing = (ring, tolerance = 0.00002) => {
  if (ring.length <= 4) return ring;
  const perpDist = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const mag = Math.sqrt(dx * dx + dy * dy);
    if (mag === 0) return Math.sqrt((p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2);
    return Math.abs(dx * (a[1] - p[1]) - dy * (a[0] - p[0])) / mag;
  };
  const dp = (pts, start, end) => {
    let maxD = 0, idx = start;
    for (let i = start + 1; i < end; i++) {
      const d = perpDist(pts[i], pts[start], pts[end]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tolerance) {
      const left = dp(pts, start, idx);
      const right = dp(pts, idx, end);
      return [...left.slice(0, -1), ...right];
    }
    return [pts[start], pts[end]];
  };
  const simplified = dp(ring, 0, ring.length - 1);
  if (
    simplified.length >= 3 &&
    (simplified[0][0] !== simplified[simplified.length - 1][0] ||
      simplified[0][1] !== simplified[simplified.length - 1][1])
  ) {
    simplified.push([...simplified[0]]);
  }
  return simplified.length >= 4 ? simplified : ring;
};

// Pick the best feature from a list (prefers containment, then closest centroid)
const pickBestFeature = (features, lat, lng) => {
  // 1) Prefer feature whose ring contains the click point
  for (const f of features) {
    if (f.geometry?.rings?.[0] && pointInRing(lng, lat, f.geometry.rings[0])) {
      return f;
    }
  }
  // 2) Closest centroid
  let best = features[0], bestDist = Infinity;
  for (const f of features) {
    const ring = f.geometry?.rings?.[0];
    if (!ring) continue;
    const cLon = ring.reduce((s, p) => s + p[0], 0) / ring.length;
    const cLat = ring.reduce((s, p) => s + p[1], 0) / ring.length;
    const d = Math.sqrt((cLat - lat) ** 2 + (cLon - lng) ** 2);
    if (d < bestDist) { bestDist = d; best = f; }
  }
  return best;
};

// Query an ArcGIS endpoint with envelope geometry
const queryArcGIS = async (baseUrl, envelope, outFields = '*', maxRecords = 10) => {
  const params = new URLSearchParams({
    geometry: envelope,
    geometryType: 'esriGeometryEnvelope',
    spatialRel: 'esriSpatialRelIntersects',
    outFields,
    returnGeometry: 'true',
    f: 'json',
    inSR: '4326',
    outSR: '4326',
    resultRecordCount: String(maxRecords),
  });
  const url = `${baseUrl}/query?${params.toString()}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!resp.ok) return null;
  const data = await resp.json();
  if (data.error) return null;
  return data;
};

// Query an ArcGIS endpoint with a point (returns only containing polygons)
const queryArcGISPoint = async (baseUrl, lat, lng, outFields = '*', maxRecords = 5) => {
  const params = new URLSearchParams({
    geometry: `${lng},${lat}`,
    geometryType: 'esriGeometryPoint',
    spatialRel: 'esriSpatialRelIntersects',
    outFields,
    returnGeometry: 'true',
    f: 'json',
    inSR: '4326',
    outSR: '4326',
    resultRecordCount: String(maxRecords),
  });
  const url = `${baseUrl}/query?${params.toString()}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!resp.ok) return null;
  const data = await resp.json();
  if (data.error) return null;
  return data;
};

// Get county FIPS from lat/lng via FCC Census Area API
const getCountyFips = async (lat, lng) => {
  try {
    const url = `${FCC_AREA_URL}?lat=${lat}&lon=${lng}&format=json`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return null;
    const data = await resp.json();
    const result = data?.results?.[0];
    if (!result) return null;
    return {
      fips: result.county_fips,
      county: result.county_name,
      state: result.state_code,
    };
  } catch {
    return null;
  }
};

// Crop code lookup
const CROP_CODES = { 1: 'Corn', 2: 'Cotton', 3: 'Rice', 4: 'Sorghum', 5: 'Soybeans', 6: 'Sunflower', 21: 'Barley', 22: 'Durum Wheat', 23: 'Spring Wheat', 24: 'Winter Wheat', 36: 'Alfalfa', 37: 'Other Hay', 41: 'Sugarbeets', 42: 'Dry Beans', 43: 'Potatoes', 44: 'Other Crops', 61: 'Fallow/Idle', 176: 'Grassland/Pasture' };

// Query USDA CSB (multi-year cascade) — fallback source
const queryCSB = async (lat, lng) => {
  for (const { year, crop } of CSB_YEARS) {
    try {
      const baseUrl = `https://pdi.scinet.usda.gov/hosting/rest/services/Hosted/Crop_Sequence_Boundary_${year}/FeatureServer/0`;

      // Try precise point query first — returns only the polygon containing the click
      let data = await queryArcGISPoint(baseUrl, lat, lng, `csbid,csbacres,${crop}`, 5);
      let best = data?.features?.length ? pickBestFeature(data.features, lat, lng) : null;

      // Fall back to small envelope if point misses (click on road/edge)
      if (!best?.geometry?.rings?.[0]) {
        const envelope = buildEnvelope(lat, lng, 0.0008);
        data = await queryArcGIS(baseUrl, envelope, `csbid,csbacres,${crop}`, 10);
        best = data?.features?.length ? pickBestFeature(data.features, lat, lng) : null;
      }

      if (!best?.geometry?.rings?.[0]) continue;

      const cropVal = best.attributes?.[crop];
      return {
        source: 'usda_csb',
        year,
        ring: simplifyRing(best.geometry.rings[0]),
        acres: best.attributes?.csbacres || null,
        crop: CROP_CODES[cropVal] || (cropVal ? `Crop ${cropVal}` : null),
        csbid: best.attributes?.csbid || null,
      };
    } catch { /* try next year */ }
  }

  // Wide fallback (~500m)
  try {
    const wideEnv = buildEnvelope(lat, lng, 0.005);
    const baseUrl = 'https://pdi.scinet.usda.gov/hosting/rest/services/Hosted/Crop_Sequence_Boundary_2022/FeatureServer/0';
    const data = await queryArcGIS(baseUrl, wideEnv, 'csbid,csbacres,r22', 15);
    if (data?.features?.length) {
      const best = pickBestFeature(data.features, lat, lng);
      if (best?.geometry?.rings?.[0]) {
        return {
          source: 'usda_csb',
          year: 2022,
          ring: simplifyRing(best.geometry.rings[0]),
          acres: best.attributes?.csbacres || null,
          crop: CROP_CODES[best.attributes?.r22] || null,
          csbid: best.attributes?.csbid || null,
        };
      }
    }
  } catch { /* no result */ }

  return null;
};

// Query a parcel ArcGIS endpoint (county or state level)
const queryParcelEndpoint = async (url, lat, lng) => {
  try {
    // Point query first — most accurate, returns only parcel containing the click
    let data = await queryArcGISPoint(url, lat, lng, '*', 5);
    let best = data?.features?.length ? pickBestFeature(data.features, lat, lng) : null;

    // Envelope fallback for edge clicks
    if (!best?.geometry?.rings?.[0]) {
      const envelope = buildEnvelope(lat, lng, 0.0003);
      data = await queryArcGIS(url, envelope, '*', 10);
      best = data?.features?.length ? pickBestFeature(data.features, lat, lng) : null;
    }

    if (!best?.geometry?.rings?.[0]) return null;
    return best;
  } catch {
    return null;
  }
};

// Query county parcel endpoint
const queryCountyParcel = async (fips, lat, lng) => {
  const config = COUNTY_PARCELS[fips];
  if (!config) return null;

  const best = await queryParcelEndpoint(config.url, lat, lng);
  if (!best) return null;

  return {
    source: 'county_parcel',
    county: config.county,
    state: config.state,
    ring: best.geometry.rings[0],  // No simplification — parcel data is survey-accurate
    attributes: best.attributes || {},
  };
};

// Query statewide parcel endpoint (keyed by 2-digit state FIPS)
const queryStateParcel = async (fips, lat, lng) => {
  const stateFips = fips?.substring(0, 2);
  const config = STATE_PARCELS[stateFips];
  if (!config) return null;

  const best = await queryParcelEndpoint(config.url, lat, lng);
  if (!best) return null;

  return {
    source: 'state_parcel',
    state: config.state,
    ring: best.geometry.rings[0],
    attributes: best.attributes || {},
  };
};

// ---- Auto-Discovery: find county parcel endpoints via ArcGIS Online search ----
const ARCGIS_SEARCH_URL = 'https://www.arcgis.com/sharing/rest/search';
const DISCOVERY_CACHE_TTL = 90 * 24 * 60 * 60 * 1000; // 90 days
const NEGATIVE_CACHE_TTL = 14 * 24 * 60 * 60 * 1000;  // 14 days for "not found"

// Check if an ArcGIS layer URL returns polygon geometry with rings for a point
const probeEndpoint = async (layerUrl, lat, lng) => {
  try {
    const params = new URLSearchParams({
      geometry: `${lng},${lat}`,
      geometryType: 'esriGeometryPoint',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'OBJECTID',
      returnGeometry: 'true',
      f: 'json',
      inSR: '4326',
      outSR: '4326',
      resultRecordCount: '1',
    });
    const resp = await fetch(`${layerUrl}/query?${params}`, { signal: AbortSignal.timeout(8000) });
    if (!resp.ok) return false;
    const data = await resp.json();
    if (data.error) return false;
    return data.features?.length > 0 && data.features[0].geometry?.rings?.length > 0;
  } catch {
    return false;
  }
};

// Resolve the queryable layer URL from a FeatureServer/MapServer base URL
const resolveLayerUrl = async (serviceUrl) => {
  // If URL already ends with /0, /1 etc., use as-is
  if (/\/\d+$/.test(serviceUrl)) return serviceUrl;
  // Otherwise, query the service to find a polygon layer
  try {
    const resp = await fetch(`${serviceUrl}?f=json`, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) return `${serviceUrl}/0`;
    const info = await resp.json();
    const layers = info.layers || [];
    const polyLayer = layers.find(l =>
      /parcel|lot|cadastr/i.test(l.name) && l.geometryType === 'esriGeometryPolygon'
    ) || layers.find(l => l.geometryType === 'esriGeometryPolygon') || layers[0];
    return `${serviceUrl}/${polyLayer?.id ?? 0}`;
  } catch {
    return `${serviceUrl}/0`;
  }
};

// Search ArcGIS Online for parcel feature services matching a county
const discoverParcelEndpoint = async (countyName, stateName, lat, lng) => {
  if (!countyName) return null;

  // Overall discovery timeout: 25 seconds
  const controller = new AbortController();
  const overallTimeout = setTimeout(() => controller.abort(), 25000);
  let found = null;

  try {
    const cleanCounty = countyName.replace(/\s+County$/i, '').trim();
    const queries = [
      `parcel ${cleanCounty} County ${stateName}`,
      `parcels ${cleanCounty} ${stateName}`,
      `${cleanCounty} County parcels`,
    ];
    const serviceTypes = ['Feature Service', 'Map Service'];

    // Collect all unique candidate URLs from all searches first (fast)
    const seenUrls = new Set();
    const allCandidates = [];

    for (const q of queries) {
      if (found || controller.signal.aborted) break;
      for (const sType of serviceTypes) {
        if (found || controller.signal.aborted) break;
        try {
          const params = new URLSearchParams({
            q, type: sType, f: 'json', num: '10',
            sortField: 'numViews', sortOrder: 'desc',
          });
          const resp = await fetch(`${ARCGIS_SEARCH_URL}?${params}`, { signal: AbortSignal.timeout(5000) });
          if (!resp.ok) continue;
          const data = await resp.json();
          if (!data.results?.length) continue;

          const candidates = data.results
            .filter(r => r.url && /parcel|cadastr|lot|land.record/i.test(r.title || ''))
            .slice(0, 3);

          for (const item of candidates) {
            if (!seenUrls.has(item.url)) {
              seenUrls.add(item.url);
              allCandidates.push(item.url);
            }
          }
        } catch { /* next */ }
      }
    }

    // Probe candidates in parallel batches of 4
    for (let i = 0; i < allCandidates.length && !found && !controller.signal.aborted; i += 4) {
      const batch = allCandidates.slice(i, i + 4);
      const results = await Promise.allSettled(
        batch.map(async (serviceUrl) => {
          const layerUrl = await resolveLayerUrl(serviceUrl);
          const works = await probeEndpoint(layerUrl, lat, lng);
          return works ? layerUrl : null;
        })
      );
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value) {
          found = r.value;
          break;
        }
      }
    }
  } catch { /* overall timeout or error */ }

  clearTimeout(overallTimeout);
  return found;
};

// Get cached endpoint from Firestore, or discover and cache a new one
const getOrDiscoverEndpoint = async (fips, countyName, stateName, lat, lng) => {
  const db = admin.firestore();
  const docRef = db.collection('parcelEndpoints').doc(fips);

  // Check Firestore cache first
  try {
    const doc = await docRef.get();
    if (doc.exists) {
      const cached = doc.data();
      const age = Date.now() - (cached.timestamp || 0);
      // Return cached URL if still valid
      if (cached.url && age < DISCOVERY_CACHE_TTL) {
        return cached.url;
      }
      // Return null (negative cache) if recently checked and nothing found
      if (!cached.url && age < NEGATIVE_CACHE_TTL) {
        return null;
      }
    }
  } catch { /* cache miss, proceed to discovery */ }

  // Discover endpoint
  const url = await discoverParcelEndpoint(countyName, stateName, lat, lng);

  // Cache result (positive or negative)
  try {
    await docRef.set({
      url: url || null,
      county: countyName,
      state: stateName,
      timestamp: Date.now(),
      discovered: !!url,
    });
  } catch { /* caching failure is non-fatal */ }

  return url;
};

// Query auto-discovered parcel endpoint
const queryDiscoveredParcel = async (fips, countyName, stateName, lat, lng) => {
  const url = await getOrDiscoverEndpoint(fips, countyName, stateName, lat, lng);
  if (!url) return null;

  const best = await queryParcelEndpoint(url, lat, lng);
  if (!best) return null;

  return {
    source: 'discovered_parcel',
    county: countyName,
    state: stateName,
    ring: best.geometry.rings[0],
    attributes: best.attributes || {},
  };
};

// ——— SAM AI Field Boundary Detection ———
// Requires HF_TOKEN secret: `firebase functions:secrets:set HF_TOKEN`
// Zoom 15 (~4.8 m/px, tile = 1.2 km²) shows whole fields in context.
// A 40-acre field = ~10% tile coverage; a house/tree = <0.1% — easy to separate.
const SAM_ZOOM = 15;

const latLngToTileCoords = (lat, lng, zoom) => {
  const n = 1 << zoom;
  const tileX = Math.floor((lng + 180) / 360 * n);
  const latRad = lat * Math.PI / 180;
  const tileY = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
  const pixX = Math.floor(((lng + 180) / 360 * n - tileX) * 256);
  const pixY = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n - tileY) * 256);
  return { tileX, tileY, pixX, pixY };
};

const tilePixelToLatLng = (px, py, tileX, tileY, zoom) => {
  const n = 1 << zoom;
  const lon = (tileX * 256 + px) / (n * 256) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - 2 * (tileY * 256 + py) / (n * 256))));
  return [lon, latRad * 180 / Math.PI]; // [lon, lat] — ring format
};

// Douglas-Peucker polyline simplification
const dpSimplify = (pts, eps) => {
  if (pts.length <= 2) return pts;
  const [x1, y1] = pts[0], [x2, y2] = pts[pts.length - 1];
  const denom = Math.sqrt((y2 - y1) ** 2 + (x2 - x1) ** 2) || 1;
  let maxD = 0, idx = 1;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i];
    const d = Math.abs((y2 - y1) * px - (x2 - x1) * py + x2 * y1 - y2 * x1) / denom;
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps) {
    const left = dpSimplify(pts.slice(0, idx + 1), eps);
    const right = dpSimplify(pts.slice(idx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [pts[0], pts[pts.length - 1]];
};

// Count foreground pixels in a decoded RGBA buffer
const countFgPixels = (data, width, height) => {
  let n = 0;
  for (let i = 0; i < width * height; i++) {
    if (data[i * 4] > 128 || data[i * 4 + 3] > 128) n++;
  }
  return n;
};

// Pick the most "field-like" mask from SAM's 3 candidates.
// Strategy: at zoom-15 a field covers ~1–55% of the tile.
// Trees/houses/roads cover <0.5%. Full background covers >70%.
// Among valid candidates we prefer the one closest to 15% (typical ~40-acre field).
const selectFieldMask = (masks) => {
  let PNG;
  try { PNG = require('pngjs').PNG; } catch { return null; }

  const scored = masks.map(m => {
    if (!m?.mask) return null;
    try {
      const buf = Buffer.from(m.mask, 'base64');
      const png = PNG.sync.read(buf);
      const total = png.width * png.height;
      const fg = countFgPixels(png.data, png.width, png.height);
      const coverage = fg / total;
      return { buf, png, coverage, samScore: m.score || 0 };
    } catch { return null; }
  }).filter(Boolean);

  if (!scored.length) return null;

  // Field range: at least 0.5% (≥2-acre field visible) and at most 65% of tile
  const candidates = scored.filter(m => m.coverage >= 0.005 && m.coverage <= 0.65);

  if (candidates.length) {
    // Pick mask whose coverage is closest to 15% (typical single field)
    return candidates.reduce((best, m) =>
      Math.abs(m.coverage - 0.15) < Math.abs(best.coverage - 0.15) ? m : best
    );
  }

  // No field-sized mask found — take the largest mask short of full background
  const fallback = scored.filter(m => m.coverage < 0.75);
  return fallback.length
    ? fallback.reduce((a, b) => b.coverage > a.coverage ? b : a)
    : null;
};

// Extract an outline polygon from a SAM mask PNG buffer
const maskToRing = (selected, tileX, tileY, zoom) => {
  const { png } = selected;
  const { width, height, data } = png;
  const isFg = (x, y) => { const i = (y * width + x) * 4; return data[i] > 128 || data[i + 3] > 128; };
  // Scanline: find leftmost / rightmost foreground pixel per row
  const STEP = 3;
  const leftEdge = [], rightEdge = [];
  for (let y = 0; y < height; y += STEP) {
    let left = -1, right = -1;
    for (let x = 0; x < width; x++) {
      if (isFg(x, y)) { if (left < 0) left = x; right = x; }
    }
    if (left >= 0) { leftEdge.push([left, y]); rightEdge.push([right, y]); }
  }
  if (leftEdge.length < 4) return null;
  // Polygon: left edge top→bottom, right edge bottom→top
  const pixPoly = [...leftEdge, ...rightEdge.reverse()];
  const simplified = dpSimplify(pixPoly, 3);
  const ring = simplified.map(([px, py]) => tilePixelToLatLng(px, py, tileX, tileY, zoom));
  return ring.length >= 4 ? ring : null;
};

const querySAMBoundary = async (lat, lng) => {
  const HF_TOKEN = process.env.HF_TOKEN;
  if (!HF_TOKEN) return null;
  const { tileX, tileY, pixX, pixY } = latLngToTileCoords(lat, lng, SAM_ZOOM);
  // 1. Fetch satellite tile from ESRI World Imagery
  const tileUrl = `https://server.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/${SAM_ZOOM}/${tileY}/${tileX}`;
  let imgBase64;
  try {
    const r = await fetch(tileUrl, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    imgBase64 = Buffer.from(await r.arrayBuffer()).toString('base64');
  } catch { return null; }
  // 2. Call Hugging Face SAM — point prompt at clicked pixel
  let allMasks;
  try {
    const r = await fetch('https://api-inference.huggingface.co/models/facebook/sam-vit-base', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${HF_TOKEN}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify({
        inputs: { image: imgBase64, input_points: [[pixX, pixY]], input_labels: [1] },
      }),
    });
    if (!r.ok) return null;
    allMasks = await r.json();
    if (!Array.isArray(allMasks) || !allMasks.length) return null;
  } catch { return null; }
  // 3. Select the most field-sized mask (not smallest object like trees/houses)
  const selected = selectFieldMask(allMasks);
  if (!selected) return null;
  // 4. Trace mask → lat/lng polygon ring
  const ring = maskToRing(selected, tileX, tileY, SAM_ZOOM);
  if (!ring) return null;
  return { source: 'ai_sam', ring };
};

exports.getFieldBoundary = onRequest({ timeoutSeconds: 120 }, async (req, res) => {
  // CORS
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).send('');

  const lat = parseFloat(req.query.lat || req.body?.lat);
  const lng = parseFloat(req.query.lng || req.body?.lng);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return res.status(400).json({ error: 'lat and lng are required numeric parameters.' });
  }

  // Clamp to valid ranges
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'lat/lng out of range.' });
  }

  try {
    // Step 1: Identify county via FCC API
    const county = await getCountyFips(lat, lng);
    const fips = county?.fips || null;

    // Step 2: Try county parcel data, then statewide parcel, then auto-discover, then CSB
    let result = null;
    if (fips) {
      result = await queryCountyParcel(fips, lat, lng);
      if (!result) {
        result = await queryStateParcel(fips, lat, lng);
      }
      if (!result) {
        result = await queryDiscoveredParcel(fips, county?.county, county?.state, lat, lng);
      }
    }

    // Step 3: Fall back to USDA CSB
    if (!result) {
      result = await queryCSB(lat, lng);
    }

    // Step 4: AI fallback — SAM on satellite imagery (requires HF_TOKEN secret)
    if (!result) {
      result = await querySAMBoundary(lat, lng);
    }

    if (!result) {
      return res.status(404).json({
        found: false,
        county: county?.county || null,
        state: county?.state || null,
        fips,
      });
    }

    return res.status(200).json({
      found: true,
      ...result,
      fips,
      countyName: county?.county || result.county || null,
      stateName: county?.state || result.state || null,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal server error.' });
  }
});

// AI cleanup/merge of as-applied controller screenshots for customer reports (Gemini image editing on Vertex AI).
const AI_IMAGE_PROMPTS = {
  cleanup: 'This is a screenshot from a drone spray controller showing the area that was sprayed, over satellite imagery. '
    + 'Remove ONLY the overlay clutter: every numbered circle badge, every green/orange waypoint dot and arrow marker, every date/time text stamp (for example "2026-07-06 21:33"), '
    + 'the white or dashed outlines of other fields, and any other app buttons or labels added by the controller software. '
    + 'Leave the satellite imagery, the road and town labels that are part of the map, and the yellow/gold spray-coverage swaths with their white flight lines exactly as they are. '
    + 'Fill each removed spot so it blends with its surroundings. Do not add, move or reshape anything. Keep the same framing, orientation, size and aspect ratio.',
  stitch: 'These photos are overlapping views of ONE drone spray job on a controller map screen, taken at different pan positions. '
    + 'Stitch them into ONE larger, seamless map image by aligning the overlapping areas (match roads, place labels, field edges, tree lines and the yellow/gold spray-coverage shapes). '
    + 'The output must contain the union of all the views: do not crop any view, make the canvas larger than a single photo, and keep every yellow/gold coverage area from every photo in its correct position relative to the others. '
    + 'Correct any perspective or screen glare so the map looks like one flat top-down image. Keep the controller map imagery and labels as they appear; do not invent new coverage, roads or fields.',
  fill: 'Image 1 is an already registered satellite-map mosaic with some blank white canvas gaps. Image 2 is a binary mask: WHITE means preserve image 1 exactly, BLACK means fill that missing area. '
    + 'Create a complete continuous satellite map by extending the neighboring terrain, roads, fields, and forest into only the black mask regions. '
    + 'Do not move, alter, crop, redraw, or remove anything in white mask regions. Never add spray coverage; only infer background map imagery in black regions. Return the same canvas framing and aspect ratio.',
  approximate: 'Create a visually coherent customer-presentation map using these images. Image 1 is the work-order satellite map and must define the overall map framing, terrain, roads, and field locations. The remaining images are controller screenshots of the same job. '
    + 'Use their yellow/gold as-applied coverage patterns as visual guidance and place similar coverage over the corresponding fields in the work-order map. Aim for a good visual resemblance, not survey-grade positional accuracy. '
    + 'Keep the work-order map recognizable, show all fields and coverage in one continuous satellite-map view, and avoid blank white areas, screenshot borders, controller UI, timestamps, or duplicated map panels. '
    + 'Do not add coverage to distant or unrelated fields. Return one polished image with the same framing as image 1. This is an approximate illustration, not a geospatially exact as-applied record.',
  flush: 'You are given a stitched controller-map image that may contain white/blank cutout regions from stitching. '
    + 'Fill those blank regions so the whole frame becomes one continuous satellite map background that matches nearby roads, fields, woods, and labels. '
    + 'Preserve all existing non-blank pixels exactly where they are, especially every yellow/gold spray-coverage swath and white flight line. '
    + 'Do not move, shrink, rotate, redraw, or invent spray coverage. Remove only seam artifacts and fill only missing blank map areas naturally.',
};

const { GoogleAuth } = require('google-auth-library');
const vertexAuth = new GoogleAuth({ scopes: 'https://www.googleapis.com/auth/cloud-platform' });

const AI_DATA_URL = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const toInlinePart = (dataUrl) => {
  const match = AI_DATA_URL.exec(String(dataUrl || ''));
  return match ? { inline_data: { mime_type: match[1], data: match[2] } } : null;
};

// Keyless: the function's own service account calls Vertex AI, so no API key is stored anywhere.
const callImageModel = async (parts, modelOverride) => {
  const model = modelOverride || process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image';
  const location = process.env.VERTEX_LOCATION || 'global';
  const projectId = process.env.GCLOUD_PROJECT || (await vertexAuth.getProjectId());
  const host = location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
  const client = await vertexAuth.getClient();
  const { token } = await client.getAccessToken();
  const response = await fetch(`https://${host}/v1/projects/${projectId}/locations/${location}/publishers/google/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.2, responseModalities: ['TEXT', 'IMAGE'] } }),
  });
  if (!response.ok) {
    console.error('Image model call failed', response.status, (await response.text()).slice(0, 500));
    throw new Error('upstream');
  }
  const data = await response.json();
  const inline = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.inlineData || p.inline_data).find(Boolean);
  if (!inline?.data) throw new Error('noimage');
  return { mime_type: inline.mimeType || inline.mime_type || 'image/png', data: inline.data };
};

exports.aiImageEdit = onRequest({ timeoutSeconds: 300, memory: '1GiB' }, async (req, res) => {
  setCors(req, res);
  if (!requirePost(req, res)) return;

  try {
    await getUserAndTenant(req);
  } catch (error) {
    return res.status(401).json({ error: 'Sign in again to use AI tools.' });
  }

  try {
    const mode = ['merge', 'fill', 'approximate'].includes(req.body?.mode) ? req.body.mode : 'cleanup';
    const images = Array.isArray(req.body?.images) ? req.body.images.slice(0, 5) : [];
    if (!images.length) return res.status(400).json({ error: 'No images provided.' });

    const imageParts = images.map(toInlinePart);
    if (imageParts.some((p) => !p)) return res.status(400).json({ error: 'Images must be JPEG, PNG or WebP.' });
    const referencePart = req.body?.reference ? toInlinePart(req.body.reference) : null;
    if (mode === 'fill' && !referencePart) return res.status(400).json({ error: 'A map preservation mask is required.' });
    if (req.body?.reference && !referencePart) return res.status(400).json({ error: 'The map preservation mask must be a JPEG, PNG or WebP image.' });
    if (JSON.stringify({ imageParts, referencePart }).length > 24 * 1024 * 1024) {
      return res.status(413).json({ error: 'Images are too large.' });
    }

    let result;
    if (mode === 'approximate') {
      result = await callImageModel([{ text: AI_IMAGE_PROMPTS.approximate }, ...imageParts]);
    } else if (mode === 'fill') {
      result = await callImageModel([{ text: AI_IMAGE_PROMPTS.fill }, imageParts[0], referencePart]);
    } else if (mode === 'cleanup') {
      result = await callImageModel([{ text: AI_IMAGE_PROMPTS.cleanup }, imageParts[0]]);
    } else if (imageParts.length === 1) {
      result = await callImageModel([{ text: AI_IMAGE_PROMPTS.cleanup }, imageParts[0]]);
    } else {
      // Stitch first while overlap cues are intact, then clean clutter, then flush any white/cutout gaps into continuous map texture.
      const stitchParts = [{ text: AI_IMAGE_PROMPTS.stitch }, ...imageParts];
      let stitched;
      try {
        stitched = await callImageModel(stitchParts, process.env.GEMINI_STITCH_MODEL || 'gemini-3-pro-image-preview');
      } catch (_) {
        stitched = await callImageModel(stitchParts);
      }
      let cleaned = stitched;
      try {
        cleaned = await callImageModel([{ text: AI_IMAGE_PROMPTS.cleanup }, { inline_data: stitched }]);
      } catch (_) {
        // Keep stitched output if cleanup fails.
      }
      try {
        result = await callImageModel([{ text: AI_IMAGE_PROMPTS.flush }, { inline_data: cleaned }]);
      } catch (_) {
        result = cleaned;
      }
    }
    return res.json({ image: `data:${result.mime_type};base64,${result.data}` });
  } catch (error) {
    console.error('aiImageEdit error', error);
    return res.status(502).json({ error: error.message === 'noimage' ? 'The AI did not return an image. Try again.' : 'The AI service could not process this image. Try again.' });
  }
});
