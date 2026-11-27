const crypto = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const { MongoClient } = require("mongodb");

const app = express();
app.use(express.json({ limit: "32kb" }));
if (process.env.NODE_ENV === "production" && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  throw new Error("Production requires a JWT_SECRET of at least 32 characters.");
}
if (process.env.NODE_ENV === "production" && (!process.env.SERVICE_AUTH_SECRET || process.env.SERVICE_AUTH_SECRET.length < 32)) {
  throw new Error("Production requires a SERVICE_AUTH_SECRET of at least 32 characters.");
}

const mongo = new MongoClient(process.env.MONGODB_URI || "mongodb://localhost:27017");
let orders;

function authenticate(req, res, next) {
  const authorization = req.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Sign in to place or view an order." });
  }
  try {
    req.customer = jwt.verify(
      authorization.slice(7),
      process.env.JWT_SECRET || "local-only-jwt-secret",
      { issuer: "swiftcart-identity" },
    );
    if (typeof req.customer.sub !== "string") throw new Error("Missing customer identity");
    return next();
  } catch {
    return res.status(401).json({ error: "Your session has expired. Sign in again." });
  }
}

function validAddress(address) {
  return address && typeof address === "object"
    && typeof address.name === "string" && address.name.trim().length >= 2
    && typeof address.phone === "string" && /^\+[1-9]\d{7,14}$/.test(address.phone)
    && typeof address.line1 === "string" && address.line1.trim().length >= 5
    && typeof address.city === "string" && address.city.trim().length >= 2
    && typeof address.postalCode === "string" && address.postalCode.trim().length >= 3;
}

function validSnapshot(snapshot) {
  if (!snapshot || snapshot.currency !== "INR" || !validAddress(snapshot.address)
    || !Array.isArray(snapshot.items) || snapshot.items.length < 1 || snapshot.items.length > 50) return false;
  const validItems = snapshot.items.every((item) => item
    && typeof item.productId === "string"
    && typeof item.name === "string"
    && Number.isInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 99
    && Number.isInteger(item.unitPrice) && item.unitPrice >= 0
    && Number.isInteger(item.lineTotal) && item.lineTotal === item.unitPrice * item.quantity);
  const subtotal = snapshot.items.reduce((sum, item) => sum + (Number.isInteger(item.lineTotal) ? item.lineTotal : 0), 0);
  return validItems
    && Number.isInteger(snapshot.subtotal) && snapshot.subtotal === subtotal
    && Number.isInteger(snapshot.deliveryFee) && snapshot.deliveryFee >= 0
    && Number.isInteger(snapshot.total) && snapshot.total === snapshot.subtotal + snapshot.deliveryFee;
}

function publicOrder(order) {
  const { _id, ...fields } = order;
  return { ...fields, id: (_id || order.id).toString() };
}

async function saveOrder({ customerId, idempotencyKey, paymentMethod, paymentReference, snapshot }) {
  const existing = await orders.findOne({ customerId, idempotencyKey });
  if (existing) {
    if (existing.paymentMethod !== paymentMethod
      || (paymentReference && existing.paymentReference !== paymentReference)) {
      return { conflict: true };
    }
    return { order: publicOrder(existing), duplicate: true };
  }

  const order = {
    orderNumber: `SC${Date.now().toString().slice(-8)}${crypto.randomInt(10, 100)}`,
    customerId,
    idempotencyKey,
    status: "CONFIRMED",
    paymentMethod,
    paymentStatus: paymentMethod === "COD" ? "PAY_ON_DELIVERY" : "PAID",
    ...(paymentReference ? { paymentReference } : {}),
    currency: snapshot.currency,
    items: snapshot.items,
    address: {
      name: snapshot.address.name.trim(),
      phone: snapshot.address.phone,
      line1: snapshot.address.line1.trim(),
      line2: typeof snapshot.address.line2 === "string" ? snapshot.address.line2.trim() : "",
      city: snapshot.address.city.trim(),
      postalCode: snapshot.address.postalCode.trim(),
    },
    subtotal: snapshot.subtotal,
    deliveryFee: snapshot.deliveryFee,
    total: snapshot.total,
    createdAt: new Date(),
  };
  const result = await orders.insertOne(order);
  return { order: publicOrder({ ...order, _id: result.insertedId }), duplicate: false };
}

app.get("/health", async (_req, res) => {
  try {
    await mongo.db().command({ ping: 1 });
    res.json({ service: "orders", status: "ok" });
  } catch {
    res.status(503).json({ service: "orders", status: "unavailable" });
  }
});

app.post("/", authenticate, async (req, res) => {
  const { items, address, paymentMethod } = req.body || {};
  const idempotencyKey = req.get("idempotency-key");
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 100) {
    return res.status(400).json({ error: "A valid Idempotency-Key header is required." });
  }
  if (!Array.isArray(items) || items.length < 1 || items.length > 50 || items.some(
    (item) => !item || typeof item.productId !== "string" || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99,
  )) {
    return res.status(400).json({ error: "Add between 1 and 50 valid items to your cart." });
  }
  if (!validAddress(address)) {
    return res.status(400).json({ error: "Enter a valid delivery name, phone, street address, city, and postal code." });
  }
  if (paymentMethod !== "COD") {
    return res.status(400).json({ error: "Online payments must be completed through the Payment service." });
  }

  try {
    const catalogUrl = process.env.CATALOG_URL || "http://localhost:4002";
    const response = await fetch(`${catalogUrl}/products`);
    if (!response.ok) throw new Error(`Catalog returned ${response.status}`);
    const { products } = await response.json();
    const productMap = new Map(products.map((product) => [product.id, product]));
    const lineItems = [];
    for (const item of items) {
      const product = productMap.get(item.productId);
      if (!product) return res.status(400).json({ error: "One or more items are no longer available. Refresh your cart." });
      lineItems.push({
        productId: product.id,
        name: product.name,
        quantity: item.quantity,
        unitPrice: product.price,
        lineTotal: product.price * item.quantity,
      });
    }

    const subtotal = lineItems.reduce((sum, item) => sum + item.lineTotal, 0);
    const result = await saveOrder({
      customerId: req.customer.sub,
      idempotencyKey,
      paymentMethod: "COD",
      snapshot: {
        items: lineItems,
        address,
        subtotal,
        deliveryFee: subtotal >= 499 ? 0 : 25,
        total: subtotal + (subtotal >= 499 ? 0 : 25),
        currency: "INR",
      },
    });
    if (result.conflict) return res.status(409).json({ error: "This checkout key was already used for a different order." });
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    if (error.code === 11000) {
      const existing = await orders.findOne({ customerId: req.customer.sub, idempotencyKey });
      if (existing && existing.paymentMethod === "COD") {
        return res.status(200).json({ order: publicOrder(existing), duplicate: true });
      }
      if (existing) return res.status(409).json({ error: "This checkout key was already used for a different order." });
    }
    console.error("Could not place order:", error.message);
    return res.status(503).json({ error: "Unable to place your order right now. Your cart has not been cleared." });
  }
});

app.post("/internal", async (req, res) => {
  const supplied = Buffer.from(req.get("x-service-secret") || "");
  const expected = Buffer.from(process.env.SERVICE_AUTH_SECRET || "local-only-service-secret");
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return res.status(403).json({ error: "Service authentication failed." });
  }
  const { customerId, paymentReference, snapshot } = req.body || {};
  const idempotencyKey = req.get("idempotency-key");
  if (typeof customerId !== "string" || typeof paymentReference !== "string"
    || typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 100
    || !validSnapshot(snapshot)) {
    return res.status(400).json({ error: "The verified payment order snapshot is invalid." });
  }
  try {
    const result = await saveOrder({
      customerId,
      idempotencyKey,
      paymentMethod: "RAZORPAY",
      paymentReference,
      snapshot,
    });
    if (result.conflict) return res.status(409).json({ error: "This checkout key was already used for a different order." });
    return res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    if (error.code === 11000) {
      const existing = await orders.findOne({ customerId, idempotencyKey });
      if (existing?.paymentMethod === "RAZORPAY" && existing.paymentReference === paymentReference) {
        return res.status(200).json({ order: publicOrder(existing), duplicate: true });
      }
      if (existing) return res.status(409).json({ error: "This checkout key was already used for a different order." });
    }
    console.error("Could not save verified payment order:", error.message);
    return res.status(503).json({ error: "Unable to confirm the paid order right now." });
  }
});

app.get("/", authenticate, async (req, res) => {
  try {
    const customerOrders = await orders.find({ customerId: req.customer.sub }).sort({ createdAt: -1 }).limit(50).toArray();
    return res.json({ orders: customerOrders.map(publicOrder) });
  } catch (error) {
    console.error("Could not load orders:", error.message);
    return res.status(503).json({ error: "Unable to load your orders." });
  }
});

async function start() {
  await mongo.connect();
  orders = mongo.db(process.env.MONGODB_DATABASE || "swiftcart").collection("orders");
  await orders.createIndex({ customerId: 1, idempotencyKey: 1 }, { unique: true });
  await orders.createIndex({ customerId: 1, createdAt: -1 });
  const port = Number(process.env.ORDERS_PORT || 4004);
  app.listen(port, () => console.log(`Orders service listening on ${port}`));
}

start().catch((error) => {
  console.error("Orders service could not start:", error.message);
  process.exitCode = 1;
});
