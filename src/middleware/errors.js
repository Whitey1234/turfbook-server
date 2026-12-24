export function notFound(req, res) {
  res.status(404).json({ error: 'Route not found' });
}
export function errorHandler(err, req, res, next) {
  // Do not log full upstream errors: request objects can contain gateway credentials.
  console.error('Request failed', {
    name: err.name || 'Error',
    status: err.status || 500,
  });
  if (err.name === 'ValidationError') return res.status(400).json({ error: err.message });
  if (err.code === 11000)
    return res.status(409).json({ error: 'A record with this value already exists' });
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
}
