# SwiftCart

A mobile-first quick-commerce starter with independently runnable API gateway, identity, catalog, cart, order, and payment services. Identity owns MySQL accounts/OTP challenges, Orders owns MongoDB order snapshots, Cart owns short-lived Redis state, and Payment owns PostgreSQL payment attempts.

## Run locally

Requirements: Node.js 20+ and Docker Desktop.

1. Copy `.env.example` to `.env`. Replace the JWT, OTP-hash, and service-auth secrets before exposing the app to a network.
2. Start local data stores and wait for health checks: `docker compose up -d --wait`.
3. Install dependencies: `npm install`.
4. To enable Razorpay, add your Razorpay **test-mode** key ID, key secret, and webhook secret to `.env`. Point the Razorpay webhook at `https://<your-public-host>/api/v1/payments/webhooks/razorpay` and subscribe to `payment.captured`. Leave the keys blank to offer COD only.
5. Start all services and the web app: `npm run dev`.
6. Open `http://localhost:5173`.

The local OTP is returned in the API response for development only. Production mode deliberately refuses OTP requests until an SMS provider is configured. Razorpay checkout is optional and requires test keys; COD works without payment-provider credentials.

## Service URLs

| Component | Local URL |
|---|---|
| Web | http://localhost:5173 |
| API Gateway | http://localhost:4000 |
| Identity | http://localhost:4001 |
| Catalog | http://localhost:4002 |
| Cart | http://localhost:4003 |
| Orders | http://localhost:4004 |
| Payments | http://localhost:4005 |

Services use `/health` for health checks. Browser traffic should go through the Gateway; the service ports are exposed locally to make development and troubleshooting straightforward.

## Current purchase flow

Browse the catalog, keep quantities in the Redis-backed cart, verify a phone number with a development OTP, then place a COD order or pay with Razorpay. Online payment attempts and provider references live in PostgreSQL. Razorpay signatures are verified server-side before the Orders service records the immutable purchase snapshot in MongoDB. Both checkout paths use idempotency keys.

## Before production

Configure an SMS OTP provider, production Razorpay keys and webhook endpoint, TLS, managed secrets, service authentication, database backups, distributed rate limits, delivery-zone/stock validation, observability, and operational order/fulfilment workflows. Do not use test keys, development secrets, or local database credentials outside local development.

## Azure VM deployment preparation

The VM deployment uses Docker Compose and Caddy for HTTPS. It does not create Azure resources or managed databases: you provide the VM, DNS name, and existing managed MySQL, MongoDB-compatible database, PostgreSQL, and Redis endpoints.

1. Create a supported Linux VM (Ubuntu 22.04/24.04 recommended), install Docker Engine and the Docker Compose plugin, and allow inbound TCP ports **22** (restrict to your IP), **80**, and **443** in its Network Security Group. Do not open application or database ports publicly.
2. Point a DNS name to the VM's public IP. Caddy obtains and renews a TLS certificate automatically, so the DNS record and inbound ports 80/443 must work before starting the deployment.
3. Clone the private repository to the VM. Copy `infra/azure-vm/.env.example` to `infra/azure-vm/.env`, fill in TLS-enabled connection strings for your **existing** managed databases, and generate independent application secrets with `openssl rand -hex 32`. Keep this file private (`chmod 600 infra/azure-vm/.env`); never commit it.
4. Ensure the managed database firewalls allow only the VM's outbound IP. Use TLS and least-privilege database users. URL-encode special characters in connection-string credentials.
5. Run `./infra/azure-vm/deploy.sh`. It builds the app images on the VM and starts them. Only Caddy publishes ports; internal APIs and database connections are not exposed as inbound VM ports.
6. Check service status with `docker compose --env-file infra/azure-vm/.env -f infra/azure-vm/compose.yaml ps` and logs with `docker compose --env-file infra/azure-vm/.env -f infra/azure-vm/compose.yaml logs --tail=100`.

The current Identity service does **not** integrate a production SMS provider and intentionally refuses OTP requests in `NODE_ENV=production`; implement and configure that integration before using real customer sign-in. Razorpay is enabled only when the key ID, key secret, and webhook secret are configured. Configure its public webhook at `https://<your-domain>/api/v1/payments/webhooks/razorpay` for `payment.captured`. The catalog is still seeded in code; inventory reservations, fulfilment, backups, monitoring, secret-manager integration, and high availability need further work before production.
