import jwt from 'jsonwebtoken';
import { getDb, asId } from '../config/db.js';
export async function requireAuth(req, res, next) {
  try {
    const token =
      req.cookies?.token || req.get('authorization')?.replace(/^Bearer /i, '');
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await getDb()
      .collection('users')
      .findOne({ _id: asId(payload.sub) });
    if (!user || user.isBlocked)
      return res.status(403).json({ error: 'Account unavailable' });
    req.user = { ...user, id: user._id.toString() };
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}
export const allowRoles =
  (...roles) =>
  (req, res, next) =>
    roles.includes(req.user?.role)
      ? next()
      : res.status(403).json({ error: 'Insufficient permissions' });
