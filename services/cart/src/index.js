const express = require("express");
const Redis = require("ioredis");
const jwt = require("jsonwebtoken");

const app = express();
app.use(express.json({ limit: "16kb" }));
if (process.env.NODE_ENV === "production" && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  throw new Error("Production requires a JWT_SECRET of at least 32 characters.");
}
const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
});
redis.on("error", (error) => console.error("Cart Redis connection error:", error.message));

function cartKey(req, res) {
  const auth = req.get("authorization") || "";
  if (auth.startsWith("Bearer ")) {
    try {
      const payload = jwt.verify(auth.slice(7), process.env.JWT_SECRET || "local-only-jwt-secret");
      if (typeof payload.sub === "string") return `customer:${payload.sub}`;
    } catch {
      res.status(401).json({ error: "Your session has expired. Sign in again." });
      return null;
    }
  }

  const guestId = req.get("x-cart-id");
  if (!guestId || !/^[\w-]{8,80}$/.test(guestId)) {
    res.status(400).json({ error: "A valid guest cart ID is required." });
    return null;
  }
  return `guest:${guestId}`;
}

async function readCart(key) {
  const saved = await redis.get(`cart:${key}`);
  return saved ? JSON.parse(saved) : { items: [] };
}

app.get("/health", async (_req, res) => {
  try {
    await redis.ping();
    res.json({ service: "cart", status: "ok" });
  } catch {
    res.status(503).json({ service: "cart", status: "unavailable" });
  }
});

app.get("/", async (req, res) => {
  const key = cartKey(req, res);
  if (!key) return;
  try {
    return res.json(await readCart(key));
  } catch (error) {
    console.error("Could not read cart:", error.message);
    return res.status(503).json({ error: "Unable to load your cart." });
  }
});

app.put("/", async (req, res) => {
  const key = cartKey(req, res);
  if (!key) return;
  const items = req.body && req.body.items;
  if (!Array.isArray(items) || items.length > 100 || items.some(
    (item) => !item || typeof item.productId !== "string" || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99,
  )) {
    return res.status(400).json({ error: "Cart items must include a product ID and quantity from 1 to 99." });
  }
  const uniqueItems = [...new Map(items.map((item) => [item.productId, item])).values()];
  try {
    const cart = { items: uniqueItems };
    await redis.set(`cart:${key}`, JSON.stringify(cart), "EX", 60 * 60 * 24 * 7);
    return res.json(cart);
  } catch (error) {
    console.error("Could not save cart:", error.message);
    return res.status(503).json({ error: "Unable to save your cart." });
  }
});

const port = Number(process.env.CART_PORT || 4003);
app.listen(port, () => console.log(`Cart service listening on ${port}`));
