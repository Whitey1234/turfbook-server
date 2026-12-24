import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { getDb } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { verifyGoogleIdToken } from '../services/google.js';
const router = Router();
const credentials = z.object({
  email: z
    .string()
    .email()
    .transform((v) => v.toLowerCase()),
  password: z.string().min(8),
});
// Cookie settings for the JWT.
// In production the client (Vercel) and the API (Render) are different sites, so the
// browser only sends the cookie on API calls when it is SameSite=None, and browsers
// only accept SameSite=None together with Secure (HTTPS).
// Locally both run on localhost, so Lax works and Secure would break plain http.
export function cookieOptions() {
  const production = process.env.NODE_ENV === 'production';
  const sameSite = (
    process.env.COOKIE_SAME_SITE || (production ? 'none' : 'lax')
  ).toLowerCase();
  return { httpOnly: true, secure: production || sameSite === 'none', sameSite };
}

function setToken(res, user) {
  const token = jwt.sign(
    { sub: (user._id || user.id).toString() },
    process.env.JWT_SECRET,
    { expiresIn: '7d' }
  );
  res.cookie('token', token, { ...cookieOptions(), maxAge: 7 * 864e5 });
}
const safe = (user) => ({
  id: (user._id || user.id).toString(),
  name: user.name,
  email: user.email,
  phone: user.phone || '',
  photoURL: user.photoURL,
  role: user.role,
});
router.post('/register', async (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(100),
      email: z.string().email(),
      password: z.string().min(8),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { name, email, password } = parsed.data,
    user = {
      name,
      email: email.toLowerCase(),
      passwordHash: await bcrypt.hash(password, 12),
      photoURL: '',
      role: 'Customer',
      isBlocked: false,
      authProvider: 'local',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
  try {
    const r = await getDb().collection('users').insertOne(user);
    user._id = r.insertedId;
  } catch (e) {
    if (e.code === 11000)
      return res.status(409).json({ error: 'Email already registered' });
    throw e;
  }
  setToken(res, user);
  res.status(201).json({ user: { ...safe(user), id: user._id.toString() } });
});
router.post('/login', async (req, res) => {
  const parsed = credentials.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const user = await getDb().collection('users').findOne({ email: parsed.data.email });
  if (
    !user ||
    !user.passwordHash ||
    !(await bcrypt.compare(parsed.data.password, user.passwordHash))
  )
    return res.status(401).json({ error: 'Email or password is incorrect' });
  if (user.isBlocked) return res.status(403).json({ error: 'This account is blocked' });
  setToken(res, user);
  res.json({ user: safe(user) });
});
router.post('/google', async (req, res) => {
  const parsed = z.object({ credential: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: 'Google credential required' });
  const identity = await verifyGoogleIdToken(
      parsed.data.credential,
      process.env.GOOGLE_CLIENT_ID
    ),
    c = getDb().collection('users');
  let user = await c.findOne({
    $or: [{ googleId: identity.googleId }, { email: identity.email }],
  });
  if (!user) {
    user = {
      googleId: identity.googleId,
      name: identity.name,
      email: identity.email,
      photoURL: identity.photoURL,
      role: 'Customer',
      isBlocked: false,
      authProvider: 'google',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const r = await c.insertOne(user);
    user._id = r.insertedId;
  } else if (!user.googleId) {
    await c.updateOne(
      { _id: user._id },
      { $set: { googleId: identity.googleId, updatedAt: new Date() } }
    );
    user.googleId = identity.googleId;
  }
  if (user.isBlocked) return res.status(403).json({ error: 'This account is blocked' });
  setToken(res, user);
  res.json({ user: safe(user) });
});
router.post('/logout', (req, res) => {
  res.clearCookie('token', cookieOptions());
  res.json({ ok: true });
});
router.get('/me', requireAuth, (req, res) => res.json({ user: safe(req.user) }));
router.patch('/profile', requireAuth, async (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(100),
      phone: z.string().trim().max(30).optional(),
    })
    .strict()
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const result = await getDb()
    .collection('users')
    .findOneAndUpdate(
      { _id: req.user._id },
      { $set: { ...parsed.data, updatedAt: new Date() } },
      { returnDocument: 'after', projection: { passwordHash: 0 } }
    );
  res.json({ user: safe(result) });
});
export default router;
