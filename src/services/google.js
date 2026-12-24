import { OAuth2Client } from 'google-auth-library';

export async function verifyGoogleIdToken(
  credential,
  clientId,
  verifier = new OAuth2Client(clientId)
) {
  if (!clientId)
    throw Object.assign(new Error('Google sign-in is not configured'), { status: 503 });
  const ticket = await verifier.verifyIdToken({
    idToken: credential,
    audience: clientId,
  });
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email || payload.email_verified !== true)
    throw Object.assign(new Error('Google email is not verified'), { status: 401 });
  return {
    googleId: payload.sub,
    email: payload.email.toLowerCase(),
    name: payload.name || payload.email,
    photoURL: payload.picture || '',
  };
}
