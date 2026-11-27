const express = require("express");
const { createProxyMiddleware } = require("http-proxy-middleware");

const app = express();
const limits = new Map();
const routes = [
  ["/api/v1/identity", process.env.IDENTITY_URL || "http://localhost:4001"],
  ["/api/v1/catalog", process.env.CATALOG_URL || "http://localhost:4002"],
  ["/api/v1/cart", process.env.CART_URL || "http://localhost:4003"],
  ["/api/v1/orders", process.env.ORDERS_URL || "http://localhost:4004"],
  ["/api/v1/payments", process.env.PAYMENT_URL || "http://localhost:4005"],
];

function rateLimit(maxRequests, windowMs) {
  return (req, res, next) => {
    const now = Date.now();
    const key = `${req.baseUrl}${req.path}:${req.ip}`;
    const current = limits.get(key);
    if (!current || now - current.startedAt >= windowMs) {
      limits.set(key, { startedAt: now, count: 1 });
      return next();
    }
    if (current.count >= maxRequests) {
      res.set("Retry-After", String(Math.ceil((windowMs - (now - current.startedAt)) / 1000)));
      return res.status(429).json({ error: "Too many requests. Please try again shortly." });
    }
    current.count += 1;
    return next();
  };
}

app.get("/health", (_req, res) => res.json({ service: "api-gateway", status: "ok" }));
app.use("/api/v1", rateLimit(300, 60_000));
app.use("/api/v1/identity/request-otp", rateLimit(5, 15 * 60_000));
app.use("/api/v1/identity/verify-otp", rateLimit(20, 15 * 60_000));

for (const [path, target] of routes) {
  app.use(
    path,
    createProxyMiddleware({
      target,
      changeOrigin: true,
      pathRewrite: (requestPath) => requestPath.replace(/^\/api\/v1\/(?:identity|catalog|cart|orders|payments)/, ""),
      on: {
        error: (_error, _req, res) => {
          if (!res.headersSent) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "The requested service is temporarily unavailable." }));
          }
        },
      },
    }),
  );
}

app.listen(Number(process.env.GATEWAY_PORT || 4000), () => {
  console.log(`API Gateway listening on ${process.env.GATEWAY_PORT || 4000}`);
});
