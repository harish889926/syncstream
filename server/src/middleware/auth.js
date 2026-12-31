import jwt from "jsonwebtoken";

export function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  // <video> tags can't set an Authorization header, so streaming requests
  // fall back to a ?token= query param carrying the same JWT.
  const token =
    (header && header.startsWith("Bearer ") ? header.slice(7) : null) ||
    req.cookies?.token ||
    req.query?.token;

  if (!token) {
    return res.status(401).json({ error: "Not authenticated" });
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    req.user = payload;
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

export function signToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || "7d" }
  );
}

// Used by the socket layer, which can't read Authorization headers the same way.
export function verifyTokenString(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}
