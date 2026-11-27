const crypto = require("node:crypto");
const { randomUUID } = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");

const app = express();

const pool = new Pool({
  connectionString: process.env.PAYMENT_DATABASE_URL
    || "postgresql://swiftcart:swiftcart_dev@localhost:5432/swiftcart_payments",
});
const razorpayEnabled = Boolean(
  process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET && process.env.RAZORPAY_WEBHOOK_SECRET,
);

if (process.env.NODE_ENV === "production"
  && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32
    || !process.env.SERVICE_AUTH_SECRET || process.env.SERVICE_AUTH_SECRET.length < 32)) {
  throw new Error("Production requires JWT_SECRET and SERVICE_AUTH_SECRET values of at least 32 characters.");
}

function authenticate(req, res, next) {
  const authorization = req.get("authorization") || "";
  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Sign in to continue with online payment." });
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
  return JSON.stringify(normalizeItems(snapshot.items)) === JSON.stringify(normalizeItems(items))
    && JSON.stringify(snapshot.address) === JSON.stringify(normalizedAddress(address));
}

function createSignature(orderId, paymentId) {
  return crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest();
}

function signatureMatches(orderId, paymentId, signature) {
  if (typeof signature !== "string" || !/^[a-f\d]{64}$/i.test(signature)) return false;
  const supplied = Buffer.from(signature, "hex");
  const expected = createSignature(orderId, paymentId);
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function intentResponse(row) {
  return {
    attemptId: row.id,
    providerOrderId: row.provider_order_id,
    keyId: process.env.RAZORPAY_KEY_ID,
    amount: row.amount_paise,
    currency: row.currency,
    total: row.snapshot.total,
  };
}

async function confirmAttempt(attempt, providerPaymentId) {
  if (attempt.state === "PAID") return attempt.order_json;
  if (!["PENDING", "PAYMENT_RECEIVED"].includes(attempt.state)
    || (attempt.provider_payment_id && attempt.provider_payment_id !== providerPaymentId)) {
    const error = new Error("This payment attempt cannot be confirmed.");
    error.status = 409;
    throw error;
  }

  await pool.query(
    `UPDATE payment_attempts SET state = 'PAYMENT_RECEIVED', provider_payment_id = $2,
     updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
    [attempt.id, providerPaymentId],
  );
  const orderUrl = process.env.ORDERS_URL || "http://localhost:4004";
  const orderResponse = await fetch(`${orderUrl}/internal`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": attempt.idempotency_key,
      "X-Service-Secret": process.env.SERVICE_AUTH_SECRET || "local-only-service-secret",
    },
    body: JSON.stringify({
      customerId: attempt.customer_id,
      paymentReference: providerPaymentId,
      snapshot: attempt.snapshot,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const orderResult = await orderResponse.json().catch(() => ({}));
  if (!orderResponse.ok || !orderResult.order) {
    throw new Error("Payment received; order confirmation is pending.");
  }

  await pool.query(
    `UPDATE payment_attempts SET state = 'PAID', order_json = $2, updated_at = CURRENT_TIMESTAMP
     WHERE id = $1`,
    [attempt.id, orderResult.order],
  );
  return orderResult.order;
}

app.post("/webhooks/razorpay", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const signature = req.get("x-razorpay-signature") || "";
  if (!webhookSecret) return res.status(503).json({ error: "Payment webhook verification is not configured." });
  if (!Buffer.isBuffer(req.body) || !/^[a-f\d]{64}$/i.test(signature)) {
    return res.status(400).json({ error: "The payment webhook could not be verified." });
  }
  const supplied = Buffer.from(signature, "hex");
  const expected = crypto.createHmac("sha256", webhookSecret).update(req.body).digest();
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return res.status(400).json({ error: "The payment webhook could not be verified." });
  }

  try {
    const event = JSON.parse(req.body.toString("utf8"));
    if (event.event !== "payment.captured") return res.json({ received: true });
    const payment = event.payload?.payment?.entity;
    if (!payment || payment.status !== "captured"
      || typeof payment.order_id !== "string" || typeof payment.id !== "string") {
      return res.status(400).json({ error: "The payment webhook payload is incomplete." });
    }
    const result = await pool.query(
      "SELECT * FROM payment_attempts WHERE provider_order_id = $1",
      [payment.order_id],
    );
    const attempt = result.rows[0];
    if (!attempt) return res.json({ received: true });
    if (payment.amount !== attempt.amount_paise || payment.currency !== attempt.currency) {
      return res.status(400).json({ error: "Payment amount does not match the checkout." });
    }
    await confirmAttempt(attempt, payment.id);
    return res.json({ received: true });
  } catch (error) {
    console.error("Could not process Razorpay webhook:", error.message);
    return res.status(503).json({ error: "Payment webhook processing is temporarily unavailable." });
  }
});

app.use(express.json({ limit: "32kb" }));

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ service: "payment", status: "ok", razorpayEnabled });
  } catch {
    res.status(503).json({ service: "payment", status: "unavailable" });
  }
});

app.get("/methods", (_req, res) => {
  res.json({ codEnabled: true, razorpayEnabled });
});

app.post("/create", authenticate, async (req, res) => {
  if (!razorpayEnabled) {
    return res.status(503).json({ error: "Online payment is not configured. Choose cash on delivery." });
  }

  const { items, address } = req.body || {};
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

  try {
    const existing = await pool.query(
      "SELECT * FROM payment_attempts WHERE customer_id = $1 AND idempotency_key = $2",
      [req.customer.sub, idempotencyKey],
    );
    if (existing.rowCount) {
      const attempt = existing.rows[0];
      if (!sameCheckout(attempt.snapshot, items, address)) {
        return res.status(409).json({ error: "This checkout key was already used with different items or delivery details." });
      }
      if (attempt.state === "PENDING") return res.json(intentResponse(attempt));
      return res.status(409).json({ error: "This checkout attempt has already been completed. Refresh your cart to continue." });
    }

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
    const total = subtotal + deliveryFee;
    const snapshot = {
      items: lineItems,
      address: normalizedAddress(address),
      subtotal,
      deliveryFee,
      total,
      currency: "INR",
    };
    const attemptId = randomUUID();
    const providerResponse = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        amount: total * 100,
        currency: "INR",
        receipt: attemptId,
        notes: { attempt_id: attemptId, customer_id: req.customer.sub },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const providerOrder = await providerResponse.json().catch(() => ({}));
    if (!providerResponse.ok || typeof providerOrder.id !== "string"
      || providerOrder.amount !== total * 100 || providerOrder.currency !== "INR") {
      console.error("Razorpay order creation failed:", providerResponse.status);
      return res.status(502).json({ error: "Unable to start online payment. Please try again or choose cash on delivery." });
    }

    const inserted = await pool.query(
      `INSERT INTO payment_attempts
       (id, customer_id, idempotency_key, provider_order_id, amount_paise, currency, state, snapshot)
       VALUES ($1, $2, $3, $4, $5, 'INR', 'PENDING', $6)
       ON CONFLICT (customer_id, idempotency_key) DO NOTHING
       RETURNING *`,
      [attemptId, req.customer.sub, idempotencyKey, providerOrder.id, total * 100, snapshot],
    );
    if (inserted.rowCount) return res.status(201).json(intentResponse(inserted.rows[0]));

    const concurrentAttempt = await pool.query(
      "SELECT * FROM payment_attempts WHERE customer_id = $1 AND idempotency_key = $2",
      [req.customer.sub, idempotencyKey],
    );
    if (concurrentAttempt.rowCount && concurrentAttempt.rows[0].state === "PENDING") {
      if (!sameCheckout(concurrentAttempt.rows[0].snapshot, items, address)) {
        return res.status(409).json({ error: "This checkout key was already used with different items or delivery details." });
      }
      return res.json(intentResponse(concurrentAttempt.rows[0]));
    }
    return res.status(409).json({ error: "This checkout attempt has already been completed." });
  } catch (error) {
    console.error("Could not start online payment:", error.message);
    return res.status(503).json({ error: "Unable to start online payment right now." });
  }
});

app.post("/verify", authenticate, async (req, res) => {
  const { attemptId, razorpay_order_id: providerOrderId, razorpay_payment_id: providerPaymentId, razorpay_signature: signature } = req.body || {};
  if (typeof attemptId !== "string" || typeof providerOrderId !== "string" || typeof providerPaymentId !== "string") {
    return res.status(400).json({ error: "The payment confirmation is incomplete." });
  }

  try {
    const result = await pool.query(
      "SELECT * FROM payment_attempts WHERE id = $1 AND customer_id = $2",
      [attemptId, req.customer.sub],
    );
    const attempt = result.rows[0];
    if (!attempt || attempt.provider_order_id !== providerOrderId) {
      return res.status(404).json({ error: "The payment attempt could not be found." });
    }
    if (!signatureMatches(providerOrderId, providerPaymentId, signature)) {
      return res.status(400).json({ error: "The payment confirmation could not be verified." });
    }
    if (attempt.state === "PAID") {
      return res.json({ order: attempt.order_json, paymentStatus: "PAID" });
    }
    const order = await confirmAttempt(attempt, providerPaymentId);
    return res.json({ order, paymentStatus: "PAID" });
  } catch (error) {
    console.error("Could not verify online payment:", error.message);
    if (error.status === 409) return res.status(409).json({ error: error.message });
    return res.status(503).json({
      error: error.message === "Payment received; order confirmation is pending."
        ? error.message
        : "Payment confirmation is temporarily unavailable. Retry before placing another order.",
      paymentReceived: true,
    });
  }
});

async function start() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payment_attempts (
      id UUID PRIMARY KEY,
      customer_id VARCHAR(64) NOT NULL,
      idempotency_key VARCHAR(100) NOT NULL,
      provider_order_id VARCHAR(100) NOT NULL UNIQUE,
      provider_payment_id VARCHAR(100),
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
  app.listen(port, () => console.log(`Payment service listening on ${port}; Razorpay ${razorpayEnabled ? "enabled" : "not configured"}`));
}

start().catch((error) => {
  console.error("Payment service could not start:", error.message);
  process.exitCode = 1;
});
