import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, Check, ChevronDown, Clock3, MapPin, Menu,
  Minus, PackageCheck, Plus, Search, ShieldCheck, ShoppingBag, Sparkles, X,
} from "lucide-react";
import { api, ApiError, type CartItem, type Customer, type Order, type Product } from "./api";

const CART_ID_KEY = "swiftcart.guest-cart";
const money = (amount: number) => `₹${amount.toFixed(0)}`;
const categoryVisuals = [
  { emoji: "🍋", image: "/images/market-produce.jpg" },
  { emoji: "🥕", image: "/images/market-basket.jpg" },
  { emoji: "🥐", image: "/images/fresh-bread.jpg" },
  { emoji: "🥛", image: "/images/milk-dairy.jpg" },
  { emoji: "🍿", image: "/images/coffee-beans.jpg" },
  { emoji: "🧃", image: "/images/citrus-drink.jpg" },
  { emoji: "🧴", image: "" },
];

function productImage(product: Product) {
  if (product.category === "Dairy") return "/images/milk-dairy.jpg";
  if (product.category === "Fruits" || product.category === "Vegetables") return "/images/market-produce.jpg";
  if (product.category === "Bakery") return "/images/fresh-bread.jpg";
  if (product.category === "Drinks") return product.id.includes("coffee") ? "/images/coffee-beans.jpg" : "/images/citrus-drink.jpg";
  if (product.category === "Snacks") return "/images/market-basket.jpg";
  return "";
}

function createId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function getCartId() {
  let id = localStorage.getItem(CART_ID_KEY);
  if (!id) {
    id = createId();
    localStorage.setItem(CART_ID_KEY, id);
  }
  return id;
}

export default function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [cartLoaded, setCartLoaded] = useState(false);
  const [cartId] = useState(getCartId);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [token, setToken] = useState<string | undefined>();
  const [demoPaymentEnabled, setDemoPaymentEnabled] = useState(false);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<"COD" | "DEMO">("COD");
  const checkoutKey = useRef(createId());
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All");
  const [searchOpen, setSearchOpen] = useState(false);
  const [panel, setPanel] = useState<"cart" | "signin" | "checkout" | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [devOtp, setDevOtp] = useState("");
  const [otpRequested, setOtpRequested] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [address, setAddress] = useState({ name: "", phone: "", line1: "", line2: "", city: "", postalCode: "" });

  useEffect(() => {
    Promise.all([api.products(), api.categories()])
      .then(([catalog, categoryList]) => {
        setProducts(catalog.products);
        setCategories(categoryList.categories);
      })
      .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not load the storefront."));
    api.cart(cartId)
      .then((savedCart) => setCart(savedCart.items))
      .catch((error: unknown) => setNotice(error instanceof Error ? error.message : "Could not load your cart."))
      .finally(() => setCartLoaded(true));
  }, [cartId]);

  useEffect(() => {
    api.paymentMethods()
      .then((methods) => setDemoPaymentEnabled(methods.demoPaymentEnabled))
      .catch(() => setDemoPaymentEnabled(false));
  }, []);

  useEffect(() => {
    checkoutKey.current = createId();
  }, [cart, address, selectedPaymentMethod]);

  useEffect(() => {
    if (!products.length || !cartLoaded) return;
    const timer = window.setTimeout(() => {
      api.saveCart(cartId, cart, token).catch((error: unknown) => {
        setNotice(error instanceof Error ? error.message : "Could not save your cart.");
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [cart, cartId, token, products.length, cartLoaded]);

  const visibleProducts = useMemo(() => products.filter((product) => {
    const matchesCategory = category === "All" || product.category === category;
    const matchesQuery = !query || `${product.name} ${product.brand} ${product.category}`.toLowerCase().includes(query.toLowerCase());
    return matchesCategory && matchesQuery;
  }), [category, products, query]);
  const cartDetails = cart.map((item) => {
    const product = products.find((candidate) => candidate.id === item.productId);
    return product ? { ...product, quantity: item.quantity } : null;
  }).filter((item): item is Product & { quantity: number } => item !== null);
  const subtotal = cartDetails.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const deliveryFee = subtotal === 0 || subtotal >= 499 ? 0 : 25;
  const totalCount = cart.reduce((sum, item) => sum + item.quantity, 0);

  function updateQuantity(productId: string, delta: number) {
    setCart((current) => {
      const existing = current.find((item) => item.productId === productId);
      if (!existing && delta > 0) return [...current, { productId, quantity: delta }];
      return current
        .map((item) => item.productId === productId ? { ...item, quantity: item.quantity + delta } : item)
        .filter((item) => item.quantity > 0);
    });
  }

  function showError(error: unknown) {
    setNotice(error instanceof ApiError ? error.message : error instanceof Error ? error.message : "Something went wrong.");
  }

  function finishOrder(savedOrder: Order) {
    setOrder(savedOrder);
    setCart([]);
    checkoutKey.current = createId();
    setPanel(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function submitPhone(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const phone = String(form.get("phone") || "").trim();
    setBusy(true);
    setNotice("");
    try {
      const result = await api.requestOtp(phone);
      setDevOtp(result.devOtp || "");
      setOtpRequested(true);
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }

  async function verifyPhone(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const phone = String(form.get("phone") || "").trim();
    const otp = String(form.get("otp") || "").trim();
    setBusy(true);
    setNotice("");
    try {
      const result = await api.verifyOtp(phone, otp);
      if (cart.length) await api.saveCart(cartId, cart, result.token);
      setToken(result.token);
      setCustomer(result.customer);
      setAddress((current) => ({ ...current, phone: result.customer.phone }));
      setPanel(null);
      setOtpRequested(false);
      setDevOtp("");
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }

  async function checkout(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) {
      setPanel("signin");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      if (selectedPaymentMethod === "COD") {
        const result = await api.placeOrder(token, cart, address, checkoutKey.current);
        finishOrder(result.order);
      } else {
        const result = await api.completeDemoPayment(token, cart, address, checkoutKey.current);
        finishOrder(result.order);
      }
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  }

  const filteredTitle = query ? `Results for “${query}”` : category === "All" ? "Popular near you" : category;

  return (
    <div className="app-shell">
      <div className="topline"><Sparkles size={13} /> THE GOOD THINGS, CLOSE BY <span>•</span> Free delivery over ₹499</div>
      <header className="site-header">
        <button className="brand" onClick={() => { setCategory("All"); setQuery(""); }} aria-label="SwiftCart home">
          <span className="brand-mark"><ShoppingBag size={21} strokeWidth={2.8} /></span>
          <span>swift<span>cart</span><small>GOOD THINGS, FAST.</small></span>
        </button>
        <button className="location-button" onClick={() => setNotice("Delivering in Indiranagar, Bengaluru")}>
          <span className="location-icon"><MapPin size={18} /></span>
          <span className="location-copy"><small>DELIVERING TO</small><strong>Indiranagar, Bengaluru <ChevronDown size={14} /></strong></span>
        </button>
        <form className={`search-bar ${searchOpen ? "search-active" : ""}`} onSubmit={(event) => event.preventDefault()}>
          <Search size={19} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} onFocus={() => setSearchOpen(true)} placeholder="Search for milk, snacks, coffee..." aria-label="Search products" />
          {query && <button type="button" className="icon-button" onClick={() => setQuery("")} aria-label="Clear search"><X size={17} /></button>}
        </form>
        <div className="header-actions">
          <button className="account-button" onClick={() => setPanel("signin")}>
            <span className="account-avatar">{customer ? "✓" : "☺"}</span><span>{customer ? "Account" : "Sign in"}</span>
          </button>
          <button className="cart-button" onClick={() => setPanel("cart")} aria-label={`Open cart, ${totalCount} items`}>
            <ShoppingBag size={19} /><span>My cart</span>{totalCount > 0 && <b>{totalCount}</b>}
          </button>
        </div>
      </header>

      <main>
        {order ? (
          <section className="order-success">
            <div className="success-icon"><PackageCheck size={36} /></div>
            <p className="eyebrow">ORDER ON ITS WAY</p>
            <h1>You're all set, {customer?.phone ? "friend" : "there"}.</h1>
            <p>Your order <strong>{order.orderNumber}</strong> is confirmed. {order.paymentMethod === "COD" ? `Pay ${money(order.total)} when it arrives.` : "Demo payment successful — no real payment was taken."}</p>
            <div className="success-meta"><span><Clock3 size={17} /> We’ll share updates as it moves</span><span><ShieldCheck size={17} /> {order.paymentMethod === "COD" ? "Cash on delivery" : "Demo only — not charged"}</span></div>
            <button className="primary-button" onClick={() => setOrder(null)}>Back to shopping <ArrowRight size={17} /></button>
          </section>
        ) : (
          <>
            <section className="hero">
              <div className="hero-layout">
                <div className="hero-copy">
                  <span className="hero-kicker"><span className="live-dot" /> YOUR NEIGHBOURHOOD, WELL STOCKED</span>
                  <h1>Good food.<br /><em>Good mood.</em></h1>
                  <p>The everyday things you love, chosen with care and at your door in about 12 minutes.</p>
                  <button className="hero-cta" onClick={() => document.getElementById("shop")?.scrollIntoView({ behavior: "smooth" })}>Explore the market <ArrowRight size={16} /></button>
                  <div className="hero-footnote"><span><Check size={14} /> Fresh, always</span><span><Check size={14} /> Here in a hurry</span></div>
                  <div className="hero-rating"><span className="rating-stars">★★★★★</span><span><strong>Loved around the corner</strong><small>Your local favourites, delivered with care</small></span></div>
                </div>
                <div className="hero-art" aria-label="Fresh market produce">
                  <img className="hero-illustration" src="/images/market-produce.jpg" alt="Fresh seasonal produce at the neighbourhood market" />
                  <div className="hero-image-caption"><span>MARKET FRESH</span><span>01 / EVERYDAY</span></div>
                  <div className="hero-float-card hero-delivery-card"><span className="hero-float-icon"><Clock3 size={16} /></span><span><strong>About 12 min</strong><small>from us to you</small></span></div>
                  <div className="hero-float-card hero-fresh-card"><span className="fresh-sparkle"><Sparkles size={15} /></span><span><strong>Picked today</strong><small>the freshest of the bunch</small></span></div>
                </div>
              </div>
              <div className="hero-bottom"><span>THE NEIGHBOURHOOD MARKET, REIMAGINED.</span><span>SCROLL TO DISCOVER ↓</span></div>
            </section>

            <section className="promise-row" aria-label="Store benefits">
              <div><span className="promise-icon mint">✳</span><span><strong>Fresh from the source</strong><small>Picked with a little extra care</small></span></div>
              <div><span className="promise-icon lemon">⌁</span><span><strong>Quick, not hurried</strong><small>Good things, right on time</small></span></div>
              <div><span className="promise-icon lilac">♡</span><span><strong>Little joys, every day</strong><small>Your local favorites, all here</small></span></div>
            </section>

            <section className="shop-section" id="shop">
              <div className="section-heading">
                <div><p className="eyebrow">A LITTLE OF EVERYTHING</p><h2>Meet your <em>market.</em></h2></div>
                <button className="text-link" onClick={() => { setCategory("All"); setQuery(""); }}>Shop all <ArrowRight size={16} /></button>
              </div>
              <div className="category-list">
                <button className={`category-pill ${category === "All" ? "selected" : ""}`} onClick={() => setCategory("All")}><span className="category-emoji">✳</span> Everything</button>
                {categories.map((name, index) => (
                  <button className={`category-pill ${category === name ? "selected" : ""}`} key={name} onClick={() => setCategory(name)}>
                    <span className="category-emoji">{categoryVisuals[index % categoryVisuals.length].emoji}</span>{name}
                  </button>
                ))}
              </div>

              <section className="market-edit" aria-label="Market edit">
                <div className="market-edit-copy"><p className="eyebrow">IN SEASON, IN YOUR NEIGHBOURHOOD</p><h2>A little closer<br />to <em>the good stuff.</em></h2><p>Peak-season fruit, crisp greens and the staples you reach for every day. Picked with care, delivered with a little love.</p><button className="market-edit-link" onClick={() => { setCategory("Fruits"); document.getElementById("product-grid")?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>Shop the fresh picks <ArrowRight size={16} /></button></div>
                <img src="/images/market-basket.jpg" alt="A colourful basket of market produce" loading="lazy" />
                <span className="market-edit-stamp">GOOD<br />GROWS<br />HERE</span>
              </section>

              <div className="section-heading product-heading">
                <div><p className="eyebrow">{query ? "FRESH FINDS" : "PICKED FOR YOUR PATCH"}</p><h2>{filteredTitle}</h2></div>
                <div className="carousel-arrows"><button aria-label="Previous products" onClick={() => document.getElementById("product-grid")?.scrollBy({ left: -320, behavior: "smooth" })}><ArrowLeft size={17} /></button><button aria-label="Next products" onClick={() => document.getElementById("product-grid")?.scrollBy({ left: 320, behavior: "smooth" })}><ArrowRight size={17} /></button></div>
              </div>
              {notice && <div className="notice" role="status">{notice}<button onClick={() => setNotice("")} aria-label="Dismiss"><X size={15} /></button></div>}
              <div className="product-grid" id="product-grid">
                {visibleProducts.map((product) => {
                  const quantity = cart.find((item) => item.productId === product.id)?.quantity || 0;
                  return (
                    <article className="product-card" key={product.id}>
                      <div className="product-art" style={{ backgroundColor: product.color }}>
                        {product.mrp > product.price && <span className="discount-tag">{Math.round((1 - product.price / product.mrp) * 100)}% OFF</span>}
                        {productImage(product) ? <img className="product-photo" src={productImage(product)} alt="" loading="lazy" /> : <span className="product-emoji" aria-hidden="true">{product.emoji}</span>}
                        <span className="product-brand">{product.brand}</span>
                      </div>
                      <div className="product-info">
                        <span className="product-shelf">{product.category}</span>
                        <p className="product-name">{product.name}</p>
                        <p className="product-size">{product.quantity}</p>
                        <div className="product-buy"><span><strong>{money(product.price)}</strong>{product.mrp > product.price && <del>{money(product.mrp)}</del>}</span>
                          {quantity === 0 ? <button className="add-button" onClick={() => updateQuantity(product.id, 1)} aria-label={`Add ${product.name} to cart`}><Plus size={19} /></button> :
                            <div className="quantity-control"><button onClick={() => updateQuantity(product.id, -1)} aria-label={`Remove one ${product.name}`}><Minus size={14} /></button><b>{quantity}</b><button onClick={() => updateQuantity(product.id, 1)} aria-label={`Add one ${product.name}`}><Plus size={14} /></button></div>}
                        </div>
                      </div>
                    </article>
                  );
                })}
                {!visibleProducts.length && <div className="empty-results"><span>🧺</span><strong>Nothing on this shelf just yet.</strong><p>Try a different search or category.</p></div>}
              </div>
            </section>
            <section className="bottom-note"><span className="note-star">✳</span><p>Life's busy. Your shopping <em>shouldn't be.</em></p><span>MADE FOR YOUR EVERYDAY.</span></section>
          </>
        )}
      </main>
      <footer><span className="footer-brand">swift<span>cart</span></span><span>Good things, fast. &nbsp; © 2026 SwiftCart</span><button onClick={() => setPanel("signin")}>Need a hand? Get in touch <ArrowRight size={14} /></button></footer>

      {panel && <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) { setPanel(null); setOtpRequested(false); } }}>
        <aside className={`side-panel ${panel === "signin" ? "signin-panel" : ""}`} role="dialog" aria-modal="true" aria-label={panel === "cart" ? "Your cart" : panel === "checkout" ? "Checkout" : "Sign in"}>
          <div className="panel-header">
            <button className="back-button" onClick={() => panel === "checkout" ? setPanel("cart") : setPanel(null)} aria-label="Close panel">{panel === "checkout" ? <ArrowLeft size={20} /> : <X size={20} />}</button>
            <div><p className="eyebrow">{panel === "cart" ? "THE GOOD STUFF" : panel === "checkout" ? "ALMOST THERE" : "WELCOME TO SWIFTCART"}</p><h2>{panel === "cart" ? "Your bag" : panel === "checkout" ? "Delivery details" : customer ? "You're signed in" : "Let's get you in."}</h2></div>
            {panel === "cart" && <span className="panel-count">{totalCount} items</span>}
          </div>

          {panel === "cart" && <>
            {cartDetails.length === 0 ? <div className="empty-cart"><span>🛍️</span><h3>Your bag's taking a breather.</h3><p>Find a few things that make your day.</p><button className="primary-button" onClick={() => setPanel(null)}>Explore the store <ArrowRight size={16} /></button></div> :
              <>
                <div className="free-delivery"><span className="delivery-progress"><i style={{ width: `${Math.min(100, subtotal / 499 * 100)}%` }} /></span><p>{subtotal >= 499 ? "Lovely — delivery is on us!" : `Add ${money(499 - subtotal)} more for free delivery`}</p></div>
                <div className="cart-items">{cartDetails.map((item) => <div className="cart-item" key={item.id}><div className="cart-item-art" style={{ backgroundColor: item.color }}>{item.emoji}</div><div className="cart-item-copy"><strong>{item.name}</strong><small>{item.quantity} · {money(item.price)}</small><b>{money(item.price * item.quantity)}</b></div><div className="quantity-control"><button onClick={() => updateQuantity(item.id, -1)} aria-label="Decrease quantity"><Minus size={14} /></button><b>{item.quantity}</b><button onClick={() => updateQuantity(item.id, 1)} aria-label="Increase quantity"><Plus size={14} /></button></div></div>)}</div>
                <div className="cart-bottom"><div className="price-line"><span>Subtotal</span><span>{money(subtotal)}</span></div><div className="price-line"><span>Delivery</span><span>{deliveryFee ? money(deliveryFee) : "FREE"}</span></div><div className="price-line total-line"><strong>To pay on delivery</strong><strong>{money(subtotal + deliveryFee)}</strong></div><button className="primary-button full-button" onClick={() => setPanel("checkout")}>Continue to checkout <ArrowRight size={17} /></button><p className="safe-note"><ShieldCheck size={15} /> Safe and secure checkout</p></div>
              </>}
          </>}

          {panel === "signin" && <div className="signin-content">
            {customer ? <><div className="logged-in"><span className="account-avatar large">✓</span><strong>{customer.phone}</strong><p>Your SwiftCart account is ready.</p><button className="secondary-button" onClick={() => { setCustomer(null); setToken(undefined); setPanel(null); }}>Sign out</button></div></> :
              !otpRequested ? <form className="auth-form" onSubmit={submitPhone}><div className="auth-art">✳</div><p>Sign in with your phone. We'll send a one-time code to make sure it's you.</p><label htmlFor="phone">PHONE NUMBER</label><input id="phone" name="phone" type="tel" placeholder="+919876543210" pattern="^\+[1-9]\d{7,14}$" required autoComplete="tel" /><button className="primary-button full-button" disabled={busy}>{busy ? "Sending your code..." : "Send me a code"} <ArrowRight size={16} /></button><small className="form-caption">By continuing, you agree to our Terms and Privacy Policy.</small></form> :
                <form className="auth-form" onSubmit={verifyPhone}><div className="auth-art">✉</div><p>Enter the six-digit code sent to your phone.</p><label htmlFor="verify-phone">PHONE NUMBER</label><input id="verify-phone" name="phone" type="tel" placeholder="+919876543210" pattern="^\+[1-9]\d{7,14}$" required autoComplete="tel" /><label htmlFor="otp">ONE-TIME CODE</label><input id="otp" name="otp" type="text" inputMode="numeric" pattern="\d{6}" maxLength={6} placeholder="6-digit code" required autoComplete="one-time-code" />{devOtp && <p className="dev-code">Local development code: <strong>{devOtp}</strong></p>}<button className="primary-button full-button" disabled={busy}>{busy ? "Checking..." : "Verify & continue"} <ArrowRight size={16} /></button><button type="button" className="text-link resend-link" onClick={() => { setOtpRequested(false); setDevOtp(""); }}>Use a different number</button></form>}
          </div>}

          {panel === "checkout" && <form className="checkout-content" onSubmit={checkout}>
            <div className="checkout-progress"><span className="step-active">1 <small>Delivery</small></span><i /><span>2 <small>Payment</small></span></div>
            {!token && <div className="signin-reminder"><span>First, let's make it yours.</span><button type="button" onClick={() => setPanel("signin")}>Sign in <ArrowRight size={14} /></button></div>}
            <label htmlFor="name">FULL NAME</label><input id="name" required minLength={2} value={address.name} onChange={(event) => setAddress({ ...address, name: event.target.value })} placeholder="Name on the door" />
            <label htmlFor="address-phone">PHONE NUMBER</label><input id="address-phone" required pattern="^\+[1-9]\d{7,14}$" value={address.phone} onChange={(event) => setAddress({ ...address, phone: event.target.value })} placeholder="+919876543210" />
            <label htmlFor="line1">DELIVERY ADDRESS</label><input id="line1" required minLength={5} value={address.line1} onChange={(event) => setAddress({ ...address, line1: event.target.value })} placeholder="House / flat, street, area" />
            <label htmlFor="line2">LANDMARK <span className="optional">(OPTIONAL)</span></label><input id="line2" value={address.line2} onChange={(event) => setAddress({ ...address, line2: event.target.value })} placeholder="Anything that helps us find you" />
            <div className="input-row"><div><label htmlFor="city">CITY</label><input id="city" required minLength={2} value={address.city} onChange={(event) => setAddress({ ...address, city: event.target.value })} placeholder="Bengaluru" /></div><div><label htmlFor="postal">POSTAL CODE</label><input id="postal" required minLength={3} value={address.postalCode} onChange={(event) => setAddress({ ...address, postalCode: event.target.value })} placeholder="560038" /></div></div>
            <p className="payment-label">PAYMENT METHOD</p>
            <div className="payment-options">
              <button type="button" className={`payment-option ${selectedPaymentMethod === "COD" ? "payment-option-selected" : ""}`} onClick={() => setSelectedPaymentMethod("COD")} aria-pressed={selectedPaymentMethod === "COD"}>
                <span className="payment-radio">{selectedPaymentMethod === "COD" ? "✓" : ""}</span><span><strong>Cash on delivery</strong><small>Pay {money(subtotal + deliveryFee)} when it arrives</small></span><span className="cash-icon">₹</span>
              </button>
              <button type="button" className={`payment-option ${selectedPaymentMethod === "DEMO" ? "payment-option-selected" : ""}`} onClick={() => setSelectedPaymentMethod("DEMO")} aria-pressed={selectedPaymentMethod === "DEMO"} disabled={!demoPaymentEnabled}>
                <span className="payment-radio">{selectedPaymentMethod === "DEMO" ? "✓" : ""}</span><span><strong>Online payment (demo)</strong><small>{demoPaymentEnabled ? "Simulates success; no real charge" : "Demo payment is disabled in production"}</small></span><span className="demo-payment-mark">✓</span>
              </button>
            </div>
            {selectedPaymentMethod === "DEMO" && <p className="demo-payment-warning">Demo only: this confirms an order but does not contact a bank or charge money.</p>}
            <div className="cart-bottom checkout-bottom"><div className="price-line total-line"><strong>{selectedPaymentMethod === "COD" ? "Total due on delivery" : "Demo total"}</strong><strong>{money(subtotal + deliveryFee)}</strong></div><button className="primary-button full-button" disabled={busy || cart.length === 0}>{busy ? (selectedPaymentMethod === "COD" ? "Placing your order..." : "Confirming demo payment...") : selectedPaymentMethod === "COD" ? "Place my order" : "Pay now (demo)"} <ArrowRight size={17} /></button><p className="safe-note"><ShieldCheck size={15} /> {selectedPaymentMethod === "COD" ? "Safe and secure checkout" : "No real payment is processed"}</p></div>
          </form>}
          {notice && panel !== "cart" && <div className="panel-notice" role="alert">{notice}</div>}
        </aside>
      </div>}
      <button className={`mobile-cart ${totalCount ? "mobile-cart-visible" : ""}`} onClick={() => setPanel("cart")}><span><ShoppingBag size={18} /> {totalCount} items</span><strong>View bag <span>{money(subtotal)}</span></strong></button>
      <button className="mobile-menu" aria-label="Open menu" onClick={() => setPanel("signin")}><Menu size={21} /></button>
    </div>
  );
}
