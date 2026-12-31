// Express 4 doesn't catch rejected promises from async handlers — an
// unhandled rejection would hang the request (and can crash Node). Wrap
// every async route so failures become a clean 500 JSON response.
export function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => {
    console.error(`${req.method} ${req.originalUrl} failed:`, err);
    if (!res.headersSent) res.status(500).json({ error: "Server error. Please try again." });
  });
}
