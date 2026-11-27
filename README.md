# SwiftCart

A mobile-first quick-commerce starter with independently runnable API gateway, identity, catalog, cart, order, and payment services. Identity owns MySQL accounts/OTP challenges, Orders owns MongoDB order snapshots, Cart owns short-lived Redis state, and Payment owns PostgreSQL payment attempts.

## Run locally

Requirements: Node.js 20+ and Docker Desktop.

1. Copy `.env.example` to `.env`. Replace the JWT, OTP-hash, and service-auth secrets before exposing the app to a network.
2. Start local data stores and wait for health checks: `docker compose up -d --wait`.
3. Install dependencies: `npm install`.
4. Start all services and the web app: `npm run dev`.
5. Open `http://localhost:5173`.

The local OTP is returned in the API response for development only. Production mode deliberately refuses OTP requests until an SMS provider is configured. COD is available in all environments; the online payment option is a development-only simulation that creates an order marked `DEMO_PAID` and never charges money. Real Razorpay integration is disabled.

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

Browse the catalog, keep quantities in the Redis-backed cart, verify a phone number with a development OTP, then place a COD order or use the development-only simulated payment. Demo attempts are recorded in PostgreSQL; the Orders service stores the immutable purchase snapshot in MongoDB with `DEMO_PAID` status. Both checkout paths use idempotency keys. The simulation makes no request to a payment provider and does not represent a real payment.

## Before production

Configure an SMS OTP provider and a real payment provider before enabling real customer sign-in or accepting payments. Add TLS, managed secrets, service authentication, database backups, distributed rate limits, delivery-zone/stock validation, observability, and operational order/fulfilment workflows. Demo payments are disabled in production and must never be treated as proof of funds.

## Azure VM deployment preparation

The VM deployment runs the application and its MySQL, MongoDB, PostgreSQL, and Redis databases with Docker Compose; database ports are not published to the internet. Caddy provides HTTPS. You provide the VM and a DNS name pointing to it. Database data is stored in Docker volumes on the VM, so arrange regular backups and understand that this single-VM setup is not highly available.

1. Create a supported Linux VM (Ubuntu 22.04/24.04 recommended), install Docker Engine and the Docker Compose plugin, and allow inbound TCP ports **22** (restrict to your IP), **80**, and **443** in its Network Security Group. Do not open application or database ports publicly.
2. Point a DNS name to the VM's public IP. Caddy obtains and renews a TLS certificate automatically, so the DNS record and inbound ports 80/443 must work before starting the deployment.
3. Clone the private repository to the VM. Copy `infra/azure-vm/.env.example` to `infra/azure-vm/.env`, set the domain, and replace every example secret with an independent value from `openssl rand -hex 32`. Keep this file private (`chmod 600 infra/azure-vm/.env`); never commit it.
4. Run `./infra/azure-vm/deploy.sh`. It builds the app images and starts the application and private database containers. Only Caddy publishes ports; internal APIs and database ports are not exposed as inbound VM ports.
5. Check service status with `docker compose --env-file infra/azure-vm/.env -f infra/azure-vm/compose.yaml ps` and logs with `docker compose --env-file infra/azure-vm/.env -f infra/azure-vm/compose.yaml logs --tail=100`.
6. Back up the database Docker volumes regularly and test restore procedures. The VM and its local volumes are a single failure domain; this Compose setup does not provide high availability.

The current Identity service does **not** integrate a production SMS provider and intentionally refuses OTP requests in `NODE_ENV=production`; implement and configure that integration before using real customer sign-in. Demo payments are disabled in production. No real payment provider is currently integrated. The catalog is still seeded in code; inventory reservations, fulfilment, backups, monitoring, secret-manager integration, and high availability need further work before production.
