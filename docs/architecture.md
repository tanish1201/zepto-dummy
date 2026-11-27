# Quick-commerce application: initial architecture

## Product direction

Build a mobile-first quick-commerce storefront for customers to find nearby stock, add everyday essentials to a cart, and place a delivery order with minimal friction. Delivery promises must be based on the selected service area and live fulfilment capacity; do not promise a fixed delivery time until operations can support it.

## Current implementation scope

The runnable starter in this repository is an initial vertical slice, not the complete target architecture below. It includes a React/TypeScript storefront and separate Node.js/Express processes for the Gateway, Identity, Catalog, Cart, Orders, and Payment. Identity uses MySQL; Orders uses MongoDB; Cart uses Redis; Payment uses PostgreSQL. Catalog data is seeded in code for the prototype. Checkout supports COD and optional Razorpay checkout; Razorpay credentials are required to enable online payments.

Inventory reservations, payment reconciliation via the configured signed webhook (`/api/v1/payments/webhooks/razorpay`), fulfilment, notifications, and a production OTP delivery provider need further production hardening. The target architecture remains the destination; do not treat these prototype boundaries or seeded data as production-ready. See [README.md](../README.md) for local and Azure VM run instructions and limitations.

### Initial assumptions

- The first launch serves one country, one currency, and a limited set of delivery zones.
- Customers sign in with a phone-number OTP. MySQL is the source of truth for customer accounts and authentication metadata.
- MongoDB stores order documents and their immutable purchase-time snapshots.
- A payment provider handles payment methods and card data. The application stores provider references and payment state, never raw card details.
- Services are independently deployable, stateless application processes. Each service owns its schema and is the only service allowed to write to that data.
- React and TypeScript are used for the web client; TypeScript services use NestJS. These are starting choices, not hard constraints.

## Service boundaries

```text
Browser / PWA
     |
     v
CDN + Web Application Firewall
     |
     v
API Gateway  ---- Identity Service ------ MySQL (identity database)
     |          Catalog Service -------- PostgreSQL (catalog database)
     |          Inventory Service ------ PostgreSQL (inventory database)
     |          Cart Service ------------ Redis (short-lived cart state)
     |          Order Service ----------- MongoDB (orders database)
     |          Payment Service --------- PostgreSQL (payment records)
     |          Fulfilment Service ------ PostgreSQL (delivery/assignment)
     |          Notification Service ---- provider integrations
     |
     +---- Message broker: domain events and asynchronous workflows
```

Each database is private to its owning service. A database-per-service is a logical ownership boundary even if early environments share a database server. No service should query another service's tables directly.

### Target services and responsibilities

| Service | Owns | Initial responsibilities |
|---|---|---|
| **API Gateway / BFF** | No business data | Public entry point, `/api/v1` routing, token validation, request IDs, rate limits, response shaping for the web client. Keep business rules in domain services. |
| **Identity** | MySQL | Customer profile, phone verification/OTP lifecycle, account status, credential and refresh-token metadata. Issue short-lived access tokens and rotate refresh tokens. |
| **Catalog** | PostgreSQL | Product descriptions, categories, images, brands, unit/variant, and searchable listing data. Expose read-optimized product and category endpoints. |
| **Inventory** | PostgreSQL | SKU availability by fulfilment location, stock reservations, reservation expiry, and inventory adjustments. This service is authoritative for sellable stock. |
| **Cart** | Redis | Customer or guest cart, quantities, selected location, and short TTL. Revalidate price and stock at checkout; cart contents are not an order guarantee. |
| **Order** | MongoDB | Order lifecycle and immutable line-item, address, price, tax, and delivery snapshots. Accept idempotent create requests and publish order events via an outbox. |
| **Payment** | PostgreSQL | Payment attempts, provider references, idempotency keys, status transitions, and refunds. Integrate with a payment provider; verify signed provider webhooks. |
| **Fulfilment** | PostgreSQL | Order picking/packing state, fulfilment location, delivery assignment, and delivery status. Can initially use manual assignment behind the same interface. |
| **Notification** | Provider-managed / minimal local state | Send OTP and order updates by SMS, email, or push. Consume events; retry transient provider errors without blocking checkout. |

Catalog, inventory, and fulfilment may start with a small operational footprint, but keeping their ownership explicit avoids coupling the order flow to a single shared schema.

## Core workflows

### Sign-in

1. The client requests an OTP for a phone number through the Gateway.
2. Identity applies rate limits, creates a short-lived verification challenge, and sends the OTP through a provider.
3. The client submits the OTP; Identity verifies it, upserts the customer in MySQL, and issues a short-lived access token plus a rotated refresh token.
4. The client stores tokens using secure, HTTP-only cookies where deployment permits. Never put long-lived tokens in browser local storage.

Store OTPs and refresh-token values as hashes, expire challenges, limit attempts, and avoid revealing whether a phone number already has an account.

### Browse and cart

1. The client selects or confirms a delivery area.
2. Catalog returns category/product data; Inventory supplies availability for the selected fulfilment area.
3. The client maintains a cart through Cart. Product details may be cached, but displayed price and availability are refreshed before checkout.

### Checkout and order placement

```text
Client -> Gateway -> Order: request checkout (idempotency key)
Order -> Inventory: reserve requested quantities
Order -> Payment: create payment attempt
Payment -> Provider: authorize/collect payment
Provider -> Payment: signed webhook / result
Order: confirm or cancel; persist state and outbox event
Broker -> Fulfilment: OrderConfirmed
Broker -> Notification: OrderConfirmed / status changes
```

- Treat checkout as a **saga**, not a distributed database transaction.
- Inventory reservations have an expiry and are released if payment fails or times out.
- Use idempotency keys for order creation and payment operations. Duplicate retries must not create duplicate charges or orders.
- Persist an order before returning its stable ID. A client timeout can then safely retry with the same idempotency key.
- Use a transactional outbox per publishing service and idempotent consumers to avoid losing or double-applying events.
- Define explicit order states, for example: `PENDING_PAYMENT`, `CONFIRMED`, `PICKING`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED`, `REFUND_PENDING`, `REFUNDED`.
- Order line items preserve product name, SKU, quantity, unit price, discount, tax, and image reference at purchase time; later catalog edits must not rewrite history.

## Communication, resilience, and consistency

- Use synchronous, versioned REST APIs for user-facing reads and commands that need an immediate answer. Start with `/api/v1`.
- Use asynchronous broker events for order lifecycle notifications, fulfilment, analytics, and other work that can complete later.
- Put timeouts on every network call; use bounded retries with backoff only for safe/idempotent operations.
- Apply circuit breakers and bulkheads around external providers and downstream calls. Return useful degraded responses: cached catalog can remain browsable, while checkout should clearly report unavailable stock/payment rather than pretending to succeed.
- Keep services stateless; store durable state in the owning database and ephemeral cart/cache state in Redis.
- Expect eventual consistency between order, payment, inventory, and fulfilment. Expose the order's current status and reconcile stuck workflows rather than implying an atomic global update.
- Add contract tests for service APIs/events and version events when changing their schemas.

## Security baseline

- TLS at every network boundary; service-to-service authentication and least-privilege identities (zero-trust, not network location alone).
- Validate access tokens at the Gateway and enforce authorization in services for sensitive operations.
- Rate-limit OTP, login, search, cart, and checkout endpoints. Validate and normalize all client input.
- Keep secrets in a managed secret store, separate by environment, and rotate them. Never commit secrets or log tokens, OTPs, payment data, or sensitive address details.
- Verify payment webhooks cryptographically and make webhook processing idempotent.
- Encrypt sensitive data at rest, restrict database network access, audit privileged actions, and define retention/deletion policies.
- Use a payment provider's hosted/tokenized collection flow; do not store card numbers or CVVs.

## Frontend experience

### Visual direction

Use a clean, high-contrast mobile-first design: warm white surfaces, dark readable text, one energetic brand accent for primary actions, and restrained color for stock/status indicators. Product photography should be consistent and compact. Keep the primary action reachable with a thumb on mobile. Show delivery area and the current delivery estimate prominently, but only when supported by fulfilment data.

### Main storefront layout

```text
+----------------------------------------------------+
| Brand   Deliver to: Home, Area   Search   Account  |
+----------------------------------------------------+
| [ Search products, brands, and categories       ]  |
| [Offer / seasonal campaign banner                  ]|
| Shop by category:                                  |
| [Produce] [Dairy] [Snacks] [Drinks] [Household]    |
| Popular near you                                   |
| +----------------+ +----------------+              |
| | product image  | | product image  |              |
| | name / size    | | name / size    |              |
| | price     [ + ]| | price     [ + ]|              |
| +----------------+ +----------------+              |
| ...                                                |
+----------------------------------------------------+
| Home        Categories       Orders       Account  |
+----------------------------------------------------+
```

Desktop can expand product grids and use a persistent category/filter rail; do not simply stretch the mobile layout.

### Screens and interaction details

1. **Delivery area** — location search, saved addresses, serviceability check, and clear out-of-zone messaging before shopping.
2. **Home** — location/delivery promise, search, category shortcuts, curated offers, and nearby popular items.
3. **Search/category** — responsive product grid, filters, sort, loading skeletons, empty results, and visible out-of-stock states.
4. **Product detail** — images, size/unit, ingredients or key attributes, price, availability, and quantity controls.
5. **Cart** — editable quantities, price breakdown, delivery/minimum-order messaging, unavailable-item handling, and a fixed checkout button on mobile.
6. **Checkout** — address, delivery instructions/slot if available, item/price review, payment selection, and a final total before placing the order.
7. **Order status** — clear timeline, item summary, support/cancellation policy, and updates driven by order events.
8. **Account** — profile, addresses, past orders, help, and sign out.

Every screen needs accessible labels, keyboard support, visible focus, sufficient contrast, and explicit loading/error/empty states. Use optimistic cart quantity updates only when failures can be reconciled clearly.

### Frontend structure

```text
apps/
  web/
    src/
      app/                 # routing, providers, app shell
      features/
        location/
        auth/
        catalog/
        search/
        cart/
        checkout/
        orders/
        account/
      components/          # shared UI primitives
      api/                  # typed API client and error mapping
      styles/
      tests/
```

Prefer feature-owned components and API hooks, a shared typed API client, and server state caching for catalog/order queries. Keep cart state in the Cart service and only mirror the minimum needed in the UI.

## Suggested repository structure

```text
apps/
  web/
services/
  api-gateway/
  identity/
  catalog/
  inventory/
  cart/
  order/
  payment/
  fulfilment/
  notification/
packages/
  contracts/               # versioned API/event schemas; no shared DB models
  observability/            # shared logging/tracing conventions
infra/
  local/                    # local compose/developer dependencies
  deployment/
docs/
  architecture.md
```

Each service should have its own `src/domain`, `src/application`, `src/infrastructure`, and `src/api` (or equivalent framework-native layers), plus unit/integration tests and a service-specific configuration example. Domain code must not depend on transport or database implementation details.

## Delivery plan

1. **Foundation:** repository conventions, local development environment, Gateway, observability, API contracts, and CI checks.
2. **Customer path:** Identity/MySQL, Catalog, delivery-area selection, and read-only storefront.
3. **Purchase path:** Cart/Redis, Inventory reservations, Order/MongoDB, Payment provider sandbox, and saga/idempotency tests.
4. **Operations path:** fulfilment workflow, notifications, cancellation/refunds, and support visibility.
5. **Hardening:** load tests for browse/checkout, failure injection for provider/broker outages, security review, dashboards, alerts, and staged rollout by delivery zone.

Initial operational targets should be agreed with the team and measured under realistic traffic. A useful starting objective is fast cached browsing (for example, p95 under 300 ms for API reads at the Gateway, excluding client network latency), while checkout correctness and clear failure handling take precedence over a latency promise that the system cannot meet.

## Decisions to confirm before implementation

- Launch region, currency, delivery zones, and whether delivery slots are needed.
- OTP provider and payment provider.
- Whether a broker (for example RabbitMQ or a managed equivalent) is available in the target environment.
- Inventory/fulfilment operating model and how delivery estimates are calculated.
- Deployment platform, expected traffic, and operational ownership.
