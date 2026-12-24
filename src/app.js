import 'express-async-errors';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import auth from './routes/auth.js';
import turfs from './routes/turfs.js';
import bookings from './routes/bookings.js';
import payments from './routes/payments.js';
import users from './routes/users.js';
import dashboard from './routes/dashboard.js';
import { notFound, errorHandler } from './middleware/errors.js';
const app = express();
app.disable('x-powered-by');
// Render (and most hosts) sit behind one proxy; trust it so req.ip is the real client IP
// and the login rate limit counts each user separately.
app.set('trust proxy', 1);
app.use(
  cors({
    origin:
      process.env.CLIENT_URL?.split(',').map((s) => s.trim()) ||
      'http://localhost:3000' ||
      'https://turfbook-client.onrender.com',
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.use(
  '/api/auth',
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
  }),
  auth
);
app.use('/api/turfs', turfs);
app.use('/api/bookings', bookings);
app.use('/api/payments', payments);
app.use('/api/users', users);
app.use('/api/dashboard', dashboard);
app.use(notFound);
app.use(errorHandler);
export default app;
