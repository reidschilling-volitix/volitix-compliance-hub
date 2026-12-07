import { auth } from '../firebase.js';
import { canvasToLimitedJpeg, loadImageElement, renderEditedImage } from '../utils/reportMap';

const AI_IMAGE_URL = 'https://us-central1-spray-drone-compliance-hub.cloudfunctions.net/aiImageEdit';

// Sends photos to the AI function and returns the result shrunk to fit a Firestore document.
export const aiEditImages = async ({ mode, images, reference }) => {
  const token = await auth.currentUser?.getIdToken?.();
  if (!token) throw new Error('Sign in again to use AI tools.');
  const response = await fetch(AI_IMAGE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ mode, images, reference: reference || undefined }),
  });
  if (response.status === 404) throw new Error('AI tools are not set up yet. Finish the Gemini key setup, then deploy the function.');
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.image) throw new Error(data.error || `AI request failed (${response.status}).`);
  const img = await loadImageElement(data.image);
  return canvasToLimitedJpeg(renderEditedImage(img, { maxWidth: 2000 }));
};
