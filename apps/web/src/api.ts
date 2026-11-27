export type Product = {
  id: string;
  name: string;
  brand: string;
  category: string;
  quantity: string;
  price: number;
  mrp: number;
  emoji: string;
  color: string;
  popular: boolean;
};

export type CartItem = { productId: string; quantity: number };
export type Customer = { id: string; phone: string };
export type Order = {
  id: string;
  orderNumber: string;
  total: number;
  status: string;
  paymentMethod: "COD" | "RAZORPAY";
  items: Array<{ name: string; quantity: number }>;
};
export type PaymentIntent = {
  attemptId: string;
  providerOrderId: string;
  keyId: string;
  amount: number;
  currency: string;
  total: number;
};
export type RazorpayConfirmation = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};

const API_URL = import.meta.env.VITE_API_URL || "/api/v1";

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}, token?: string, cartId?: string): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (cartId) headers.set("X-Cart-Id", cartId);
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, { ...options, headers });
  } catch {
    throw new ApiError("Can't reach SwiftCart right now. Check that the services are running.", 0);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error || "Something went wrong. Please try again.", response.status);
  return data as T;
}

export const api = {
  products: () => request<{ products: Product[] }>("/catalog/products"),
  categories: () => request<{ categories: string[] }>("/catalog/categories"),
  cart: (cartId: string, token?: string) =>
    request<{ items: CartItem[] }>("/cart", {}, token, cartId),
  saveCart: (cartId: string, items: CartItem[], token?: string) =>
    request<{ items: CartItem[] }>("/cart", { method: "PUT", body: JSON.stringify({ items }) }, token, cartId),
  requestOtp: (phone: string) =>
    request<{ message: string; devOtp?: string }>("/identity/request-otp", {
      method: "POST",
      body: JSON.stringify({ phone }),
    }),
  verifyOtp: (phone: string, otp: string) =>
    request<{ token: string; customer: Customer }>("/identity/verify-otp", {
      method: "POST",
      body: JSON.stringify({ phone, otp }),
    }),
  paymentMethods: () => request<{ codEnabled: boolean; razorpayEnabled: boolean }>("/payments/methods"),
  createPayment: (token: string, items: CartItem[], address: Record<string, string>, idempotencyKey: string) =>
    request<PaymentIntent>("/payments/create", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ items, address }),
    }, token),
  verifyPayment: (token: string, attemptId: string, confirmation: RazorpayConfirmation) =>
    request<{ order: Order; paymentStatus: "PAID" }>("/payments/verify", {
      method: "POST",
      body: JSON.stringify({ attemptId, ...confirmation }),
    }, token),
  placeOrder: (token: string, items: CartItem[], address: Record<string, string>, idempotencyKey: string) =>
    request<{ order: Order }>("/orders", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify({ items, address, paymentMethod: "COD" }),
    }, token),
};
