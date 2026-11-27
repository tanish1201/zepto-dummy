const crypto = require("node:crypto");
const { randomUUID } = require("node:crypto");
const express = require("express");
const jwt = require("jsonwebtoken");
const mysql = require("mysql2/promise");

const app = express();
app.use(express.json({ limit: "16kb" }));
if (process.env.NODE_ENV === "production"
  && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32
    || !process.env.OTP_HASH_SECRET || process.env.OTP_HASH_SECRET.length < 32)) {
  throw new Error("Production requires JWT_SECRET and OTP_HASH_SECRET values of at least 32 characters.");
}

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || "localhost",
  port: Number(process.env.MYSQL_PORT || 3306),
  database: process.env.MYSQL_DATABASE || "swiftcart_identity",
  user: process.env.MYSQL_USER || "swiftcart",
  password: process.env.MYSQL_PASSWORD || "swiftcart_dev",
  waitForConnections: true,
  connectionLimit: 10,
});

function hashOtp(phone, otp) {
  return crypto
    .createHmac("sha256", process.env.OTP_HASH_SECRET || "local-only-otp-secret")
    .update(`${phone}:${otp}`)
    .digest("hex");
}

function validPhone(phone) {
  return typeof phone === "string" && /^\+[1-9]\d{7,14}$/.test(phone);
}

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ service: "identity", status: "ok" });
  } catch {
    res.status(503).json({ service: "identity", status: "unavailable" });
  }
});

app.post("/request-otp", async (req, res) => {
  const { phone } = req.body || {};
  if (!validPhone(phone)) {
    return res.status(400).json({ error: "Enter a phone number in international format, for example +14155550123." });
  }
  if (process.env.NODE_ENV === "production") {
    return res.status(503).json({ error: "Phone verification is not configured." });
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
  try {
    await pool.execute(
      `INSERT INTO otp_challenges (phone, code_hash, expires_at, attempts, consumed_at)
       VALUES (?, ?, ?, 0, NULL)
       ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), expires_at = VALUES(expires_at),
       attempts = 0, consumed_at = NULL`,
      [phone, hashOtp(phone, otp), expiresAt],
    );
    return res.json({
      message: "Verification code sent.",
      ...(process.env.NODE_ENV !== "production" ? { devOtp: otp } : {}),
    });
  } catch (error) {
    console.error("Could not create OTP challenge:", error.message);
    return res.status(503).json({ error: "Unable to start phone verification." });
  }
});

app.post("/verify-otp", async (req, res) => {
  const { phone, otp } = req.body || {};
  if (!validPhone(phone) || typeof otp !== "string" || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({ error: "Enter a valid phone number and six-digit code." });
  }

  let connection;
  let transactionOpen = false;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionOpen = true;
    const [challenges] = await connection.execute(
      "SELECT code_hash, expires_at, attempts, consumed_at FROM otp_challenges WHERE phone = ? FOR UPDATE",
      [phone],
    );
    const challenge = challenges[0];
    if (!challenge || challenge.consumed_at || new Date(challenge.expires_at) <= new Date() || challenge.attempts >= 5) {
      await connection.rollback();
      transactionOpen = false;
      return res.status(400).json({ error: "The code is invalid or expired. Request a new code." });
    }

    const suppliedHash = Buffer.from(hashOtp(phone, otp), "hex");
    const expectedHash = Buffer.from(challenge.code_hash, "hex");
    const matches = suppliedHash.length === expectedHash.length && crypto.timingSafeEqual(suppliedHash, expectedHash);
    if (!matches) {
      await connection.execute("UPDATE otp_challenges SET attempts = attempts + 1 WHERE phone = ?", [phone]);
      await connection.commit();
      transactionOpen = false;
      return res.status(400).json({ error: "The code is incorrect." });
    }

    const customerId = randomUUID();
    await connection.execute(
      "INSERT INTO customers (id, phone) VALUES (?, ?) ON DUPLICATE KEY UPDATE phone = VALUES(phone)",
      [customerId, phone],
    );
    const [customers] = await connection.execute("SELECT id, phone FROM customers WHERE phone = ?", [phone]);
    await connection.execute("UPDATE otp_challenges SET consumed_at = NOW() WHERE phone = ?", [phone]);
    await connection.commit();
    transactionOpen = false;

    const customer = customers[0];
    const token = jwt.sign(
      { phone: customer.phone },
      process.env.JWT_SECRET || "local-only-jwt-secret",
      { subject: customer.id, expiresIn: "1h", issuer: "swiftcart-identity" },
    );
    return res.json({ token, customer: { id: customer.id, phone: customer.phone } });
  } catch (error) {
    if (connection && transactionOpen) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("Could not roll back OTP verification:", rollbackError.message);
      }
    }
    console.error("Could not verify OTP:", error.message);
    return res.status(503).json({ error: "Unable to verify the code right now." });
  } finally {
    if (connection) connection.release();
  }
});

const port = Number(process.env.IDENTITY_PORT || 4001);
app.listen(port, () => console.log(`Identity service listening on ${port}`));
