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

## Azure AKS deployment preparation

The starter includes container build files and AKS manifests under `infra/azure`. The Bicep template provisions **only** a basic Azure Container Registry and a single-node AKS cluster in the selected resource group. AKS worker nodes, registry storage, networking, and load balancers incur Azure charges; check current Central India pricing and set a budget alert before provisioning. Delete the resource group when finished testing if you no longer need it.

The template does **not** create production databases. Before deploying workloads, provision managed MySQL, MongoDB-compatible storage, PostgreSQL, and Redis, then configure the connection strings below. Do not expose local Compose databases to the internet or reuse local passwords in Azure.

1. Sign in with `az login`, select the intended subscription, and create a resource group in `centralindia`.
2. Deploy `infra/azure/aks.bicep`, then attach the resulting ACR to AKS (`az aks update --attach-acr`) and fetch cluster credentials.
3. Build and push each service image with `services/Dockerfile`, passing its workspace name as `--build-arg SERVICE=<workspace>`; build the storefront with `apps/web/Dockerfile`. Tag images with the ACR login server.
4. Update the image names in `infra/azure/k8s/kustomization.yaml` to the ACR login server. Create the Kubernetes secrets referenced in `workloads.yaml` from managed database connection strings and strong runtime secrets, then apply `kubectl apply -k infra/azure/k8s`.
5. Check rollout and pod health with `kubectl -n swiftcart get deployments,pods,services`. The web LoadBalancer address serves the app and proxies `/api` to the internal Gateway.

The AKS manifest is a **single-node staging baseline**, not a production high-availability setup. Configure multiple appropriately sized nodes, autoscaling, ingress/TLS, monitoring, network restrictions/private database access, backups, and secret rotation before production. Identity intentionally refuses OTP requests in production until an SMS provider is integrated; configure that first for a usable deployed sign-in/checkout flow. Razorpay remains disabled unless all three Razorpay values are provisioned as Kubernetes secrets.
