# TurfBook: Server (API)

Express + MongoDB API for **TurfBook**, a turf booking app with three roles: **Customer**, **Turf Owner** and **Admin**. Players book hourly slots, pay with SSLCommerz (sandbox), and owners approve.

| | Link |
|---|---|
| Live API | https://turfbook-server.onrender.com (health check: https://turfbook-server.onrender.com/api/health) |
| Live client | https://turfbook-client.onrender.com |
| Client repo | https://github.com/Whitey1234/turfbook-client |
| Server repo | https://github.com/Whitey1234/turfbook-server |

> Both apps run on Render's free plan, which sleeps when idle. The first visit can take up to a minute to wake the server; after that it is fast.

The client README has the problem statement, feature list, test logins and the main design decision.

## Tech stack

Node.js (ES modules), Express 4, MongoDB native driver (Atlas), jsonwebtoken, bcryptjs, zod, google-auth-library, axios (SSLCommerz), express-rate-limit, node:test + supertest.

## Authentication and authorization

1. `POST /api/auth/login` (or `/register`, `/google`) checks the user and signs a **JWT** (`sub` = user id, 7 days).
2. The JWT is sent back in an **httpOnly cookie** `token`. JavaScript in the browser cannot read it, which protects it from XSS. The browser attaches it automatically.
3. `requireAuth` (`src/middleware/auth.js`) runs on every private route: it verifies the JWT, loads the user from MongoDB and rejects **blocked** users, even if their token is still valid.
4. `allowRoles('Admin')`, `allowRoles('Turf Owner', 'Admin')`, etc. block a valid token that has the wrong role (`403`).
5. Ownership is checked inside the handlers: an owner can edit only their own turfs and a customer only their own bookings.

## Business rules enforced on the server

- **No double booking**: booking create and reschedule run in a MongoDB transaction that locks a `reservationDays` document per turf + date, then checks for any overlapping active booking (`src/services/booking.js`).
- Whole-hour slots only, inside opening hours, on open weekdays, not in the past (Asia/Dhaka date).
- An unpaid `Pending` booking holds its slot for **15 minutes**, then becomes `Cancelled`.
- A booking becomes `Paid` only after the server calls the **SSLCommerz validation API** and checks transaction id, amount, currency and status (`src/services/payment.js`).
- Status changes allowed: `Paid → Approved / Rejected` and `Approved → Completed` (owner or admin), `Pending / Paid → Cancelled` (customer).
- Admin cannot block themselves, change their own role or remove the last active admin.

## API

| Method | Path | Who | What |
|---|---|---|---|
| POST | `/api/auth/register` | public | email + password sign up (role Customer) |
| POST | `/api/auth/login` | public | sign in, sets cookie |
| POST | `/api/auth/google` | public | sign in with a Google ID token |
| POST | `/api/auth/logout` | any | clears cookie |
| GET | `/api/auth/me` | signed in | current user |
| PATCH | `/api/auth/profile` | signed in | update name / phone |
| GET | `/api/turfs` | public | list with `search, location, minPrice, maxPrice, facilities, sort, page, limit` |
| GET | `/api/turfs/:id` | public | turf details |
| GET | `/api/turfs/:id/availability?date=` | public | booked ranges for a date |
| POST | `/api/turfs` | Owner, Admin | create turf |
| PATCH / DELETE | `/api/turfs/:id` | owner of turf, Admin | update / delete |
| GET | `/api/turfs/owner/mine` | Owner, Admin | my turfs |
| GET | `/api/turfs/admin/all` | Admin | all turfs |
| POST | `/api/bookings` | Customer | create a Pending booking |
| GET | `/api/bookings` | signed in | own (customer), own turfs' (owner) or all (admin) |
| GET | `/api/bookings/:id` | involved users, Admin | one booking |
| PATCH | `/api/bookings/:id` | Customer (own, unpaid) | change date / time |
| PATCH | `/api/bookings/:id/status` | Owner of turf, Admin | approve / reject / complete |
| PATCH | `/api/bookings/:id/cancel` | Customer (own) | cancel |
| DELETE | `/api/bookings/:id` | Customer (own, unpaid), Admin | delete |
| POST | `/api/payments/initiate` | Customer | create SSLCommerz session, returns `checkoutUrl` |
| POST | `/api/payments/success` `fail` `cancel` | SSLCommerz | gateway redirects; server validates, then redirects to the client |
| POST | `/api/payments/ipn` | SSLCommerz | server-to-server notification |
| GET | `/api/payments` | signed in | own payments (admin: all) |
| GET | `/api/users` | Admin | users with `search, role, status, page` |
| PATCH | `/api/users/:id/role` `block` `unblock` | Admin | manage users |
| GET | `/api/dashboard/admin` `owner` `customer` | that role | stats for dashboards |

## Run locally

```bash
npm install
cp .env.example .env   # fill in real values, never commit .env
npm run dev            # http://localhost:4000
npm test               # unit tests (node:test)
```

The MongoDB deployment must support transactions (Atlas does: it is a replica set).

| Variable | Meaning |
|---|---|
| `MONGODB_URI` | Atlas connection string |
| `JWT_SECRET` | long random string used to sign JWTs |
| `CLIENT_URL` | allowed frontend origin(s), comma separated; the first one is used for redirects |
| `API_PUBLIC_URL` | public URL of this API, SSLCommerz calls back here |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `SSLCOMMERZ_STORE_ID` / `SSLCOMMERZ_STORE_PASSWORD` | sandbox store credentials |
| `COOKIE_SAME_SITE` | optional. Defaults to `none` when `NODE_ENV=production` (client and API are different sites) and `lax` locally |
| `NODE_ENV` | `production` on the host, so the cookie is `Secure` |

## Folder guide

```
src/
  server.js          loads env, connects MongoDB, starts Express
  app.js             middleware (CORS, JSON, cookies, rate limit) and routes
  config/db.js       MongoDB connection and indexes
  middleware/        requireAuth, allowRoles, error handler
  routes/            auth, turfs, bookings, payments, users, dashboard
  services/          booking rules (day lock), payment validation, Google token check
tests/               node:test unit tests
```
