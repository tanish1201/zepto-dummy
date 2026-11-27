import type { RazorpayConfirmation } from "./api";

type RazorpayOptions = {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  prefill: { name: string; contact: string };
  theme: { color: string };
  handler: (response: RazorpayConfirmation) => void | Promise<void>;
  modal: { ondismiss: () => void };
};

type RazorpayFailure = { error?: { description?: string } };

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => {
      open: () => void;
      on: (event: "payment.failed", callback: (response: RazorpayFailure) => void) => void;
    };
  }
}

export {};
