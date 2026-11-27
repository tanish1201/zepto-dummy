const crypto = require("node:crypto");
const { randomUUID } = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");

const app = express();
app.use(express.json({ limit: "32kb" }));

const pool = new Pool({
  connectionString: process.env.PAYMENT_DATABASE_URL
    || "postgresql://swiftcart:swiftcart_dev@localhost:5432/swiftcart_payments",
});
const demoPaymentsEnabled = process.env.NODE_ENV !== "production";

if (process.env.NODE_ENV === "production"
  && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32
    || !process.env.SERVICE_AUTH_SECRET || process.env.SERVICE_AUTH_SECRET.length < 32)) {
  throw new Error("Production requires JWT_SECRET and SERVICE_AUTH_SECRET values of at least 32 characters.");
}

function authenticate(req, res, next) {
  const authorization = req.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Sign in to continue with checkout." });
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

function normalizedAddress(address) {
  return {
    name: address.name.trim(),
    phone: address.phone,
    line1: address.line1.trim(),
    line2: typeof address.line2 === "string" ? address.line2.trim() : "",
    city: address.city.trim(),
    postalCode: address.postalCode.trim(),
  };
}

function sameCheckout(snapshot, items, address) {
  const normalizeItems = (values) => values
    .map((item) => [item.productId, item.quantity])
    .sort(([productA], [productB]) => productA.localeCompare(productB));
  const savedAddress = normalizedAddress(snapshot.address);
  const requestedAddress = normalizedAddress(address);
  const addressesMatch = ["name", "phone", "line1", "line2", "city", "postalCode"]
    .every((field) => savedAddress[field] === requestedAddress[field]);
  return JSON.stringify(normalizeItems(snapshot.items)) === JSON.stringify(normalizeItems(items))
    && addressesMatch;
}

function validateCheckout(items, address, idempotencyKey) {
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 100) {
    return "A valid Idempotency-Key header is required.";
  }
  if (!Array.isArray(items) || items.length < 1 || items.length > 50 || items.some(
    (item) => !item || typeof item.productId !== "string"
      || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99,
  )) {
    return "Add between 1 and 50 valid items to your cart.";
  }
  if (!validAddress(address)) {
    return "Enter a valid delivery name, phone, street address, city, and postal code.";
  }
  return null;
}

async function findAttempt(customerId, idempotencyKey) {
  const result = await pool.query(
    "SELECT * FROM demo_payment_attempts WHERE customer_id = $1 AND idempotency_key = $2",
    [customerId, idempotencyKey],
  );
  return result.rows[0] || null;
}

async function saveDemoOrder(attempt) {
  const orderUrl = process.env.ORDERS_URL || "http://localhost:4004";
  const response = await fetch(`${orderUrl}/internal`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": attempt.idempotency_key,
      "X-Service-Secret": process.env.SERVICE_AUTH_SECRET || "local-only-service-secret",
    },
    body: JSON.stringify({
      customerId: attempt.customer_id,
      paymentReference: attempt.payment_reference,
      snapshot: attempt.snapshot,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.order) {
    throw new Error(`Orders service could not save demo order (HTTP ${response.status}).`);
  }

  await pool.query(
    `UPDATE demo_payment_attempts
     SET state = 'DEMO_PAID', order_json = $2, updated_at = CURRENT_TIMESTAMP
     WHERE id = $1`,
    [attempt.id, result.order],
  );
  return result.order;
}

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ service: "payment", status: "ok", demoPaymentsEnabled });
  } catch {
    res.status(503).json({ service: "payment", status: "unavailable" });
  }
});

app.get("/methods", (_req, res) => {
  res.json({ codEnabled: true, demoPaymentEnabled: demoPaymentsEnabled });
});

app.post("/demo", authenticate, async (req, res) => {
  if (!demoPaymentsEnabled) {
    return res.status(403).json({ error: "Demo payments are disabled outside development." });
  }

  const { items, address } = req.body || {};
  const idempotencyKey = req.get("idempotency-key");
  const validationError = validateCheckout(items, address, idempotencyKey);
  if (validationError) return res.status(400).json({ error: validationError });

  try {
    let attempt = await findAttempt(req.customer.sub, idempotencyKey);
    if (attempt) {
      if (!sameCheckout(attempt.snapshot, items, address)) {
        return res.status(409).json({ error: "This checkout key was already used with different items or delivery details." });
      }
      if (attempt.state === "DEMO_PAID" && attempt.order_json) {
        return res.json({ order: attempt.order_json, paymentStatus: "DEMO_PAID", demo: true });
      }
    } else {
      const catalogUrl = process.env.CATALOG_URL || "http://localhost:4002";
      const catalogResponse = await fetch(`${catalogUrl}/products`, { signal: AbortSignal.timeout(8000) });
      if (!catalogResponse.ok) throw new Error(`Catalog returned ${catalogResponse.status}`);
      const { products } = await catalogResponse.json();
      const productMap = new Map(products.map((product) => [product.id, product]));
      const lineItems = [];
      for (const item of items) {
        const product = productMap.get(item.productId);
        if (!product) {
          return res.status(400).json({ error: "One or more items are no longer available. Refresh your cart." });
        }
        lineItems.push({
          productId: product.id,
          name: product.name,
          quantity: item.quantity,
          unitPrice: product.price,
          lineTotal: product.price * item.quantity,
        });
      }

      const subtotal = lineItems.reduce((sum, item) => sum + item.lineTotal, 0);
      const deliveryFee = subtotal >= 499 ? 0 : 25;
      const snapshot = {
        items: lineItems,
        address: normalizedAddress(address),
        subtotal,
        deliveryFee,
        total: subtotal + deliveryFee,
        currency: "INR",
      };
      const attemptId = randomUUID();
      const paymentReference = `DEMO-${attemptId}`;
      const inserted = await pool.query(
        `INSERT INTO demo_payment_attempts
         (id, customer_id, idempotency_key, payment_reference, amount_paise, currency, state, snapshot)
         VALUES ($1, $2, $3, $4, $5, 'INR', 'PROCESSING', $6)
         ON CONFLICT (customer_id, idempotency_key) DO NOTHING
         RETURNING *`,
        [attemptId, req.customer.sub, idempotencyKey, paymentReference, snapshot.total * 100, snapshot],
      );
      attempt = inserted.rows[0] || await findAttempt(req.customer.sub, idempotencyKey);
      if (!attempt) throw new Error("Could not save demo payment attempt.");
      if (!sameCheckout(attempt.snapshot, items, address)) {
        return res.status(409).json({ error: "This checkout key was already used with different items or delivery details." });
      }
      if (attempt.state === "DEMO_PAID" && attempt.order_json) {
        return res.json({ order: attempt.order_json, paymentStatus: "DEMO_PAID", demo: true });
      }
    }

    const order = await saveDemoOrder(attempt);
    return res.status(201).json({ order, paymentStatus: "DEMO_PAID", demo: true });
  } catch (error) {
    console.error("Could not complete demo payment:", error.message);
    return res.status(503).json({ error: "Could not complete the demo checkout. Your cart has not been cleared." });
  }
});

async function start() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS demo_payment_attempts (
      id UUID PRIMARY KEY,
      customer_id VARCHAR(64) NOT NULL,
      idempotency_key VARCHAR(100) NOT NULL,
      payment_reference VARCHAR(100) NOT NULL UNIQUE,
      amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
      currency CHAR(3) NOT NULL DEFAULT 'INR',
      state VARCHAR(32) NOT NULL,
      snapshot JSONB NOT NULL,
      order_json JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (customer_id, idempotency_key)
    )
  `);
  const port = Number(process.env.PAYMENT_PORT || 4005);
  app.listen(port, () => console.log(`Payment service listening on ${port}; demo payments ${demoPaymentsEnabled ? "enabled" : "disabled"}`));
}

start().catch((error) => {
  console.error("Payment service could not start:", error.message);
  process.exitCode = 1;
});
