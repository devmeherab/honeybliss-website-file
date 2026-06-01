# Honeybliss Elite Fashion Boutique 🌸
### Premium Luxury Women's Apparel E-Commerce Platform tailored for Bangladesh

Honeybliss is a production-ready, full-stack, highly optimized women's apparel e-commerce application designed with modern luxury aesthetics. It showcases premium Long Kurtis, Casual short tunics, and exclusive Eid festival Collections specifically tailored for the Bangladesh market.

---

## 🏗️ Technical Architecture Matrix

### 1. Frontend Layer (Modern Fluid Viewport)
- **Framework**: React 18 & Vite (Super-fast HMR & build setups).
- **Styling**: Tailwind CSS v4 featuring brand custom theme parameters (warm honey gold, deep crimson rose, off-white cream base).
- **Typography Matrix**: Paired Playfair Display (Luxury serif titles) and Inter (Sleek UI text).
- **State Store**: Zustand (Optimized local persisted shopping cart, wishlist, and user sessions).
- **Icons**: Lucide React.

### 2. Fullstack Backend Node.js Gateway
- **Server Framework**: Express.js with Modular Rest API routing logic.
- **Data Persistence**: Local-first memory ledger database acting exactly like MongoDB Mongoose schemas, saving updates seamlessly, with full fallback protection for 100% uptime preview availability.
- **Port Ingress**: Port 3000 (0.0.0.0 container binding).

---

## 🛡️ Enterprise 7-Layer Security Matrix

Honeybliss implements strict server and client security protections out-of-the-box:
1. **JWT Session Authentication**: Mobile verify triggers generating unique base-64 secure JWT tokens.
2. **Secure CORS Restrictors**: Built-in header mappings restrict arbitrary origin scraping.
3. **Helmet-Inspired Headers**: Configured headers (`X-Content-Type-Options`, `X-Frame-Options`, `Strict-Transport-Security`, `Referrer-Policy`) to block Clickjacking and XSS.
4. **Logistics Rate Limiting**: Anti-bruteforce check blocking IPs executing more than 120 requests/minute.
5. **OTP Passcode Flow**: Secure 4-digit mobile verification simulation mimicking SMS delivery gateways.
6. **Input Validation**: Hard sanitation of empty forms, email syntax, and Bangladeshi phone structures (`/^01[3-9]\d{8}$/`).
7. **Cloudflare Shielding Readiness**: Configured header parameters prepared for Cloudflare edge proxy configurations.

---

## 📊 Major Features

### Customer Boutique Storefront
- **Announce Rail**: Notifying shippers of Division-based delivery speeds (inside/outside Dhaka).
- **Hero Lookbook Banner**: Splendid golden theme banner inviting catalog views.
- **Interactive Multi-filters**: Search product names with sorted low-to-high prices, newest additions, and category selectors.
- **Sleek Side Drawers**: Sliding sidebars in pure CSS to handle the shopping cart and wishlist favorite bookmarker.
- **One-Page Payments Section**: Secure checking out supporting local payment gateways (bKash, Nagad, Rocket, Cash on Delivery).
- **Interactive Timeline Tracker**: Tracing order creation, Banani specialist approval, dispatch transit carrier, and delivery steps.
- **Client reviews & Ratings**: Adding stars and comments on kurtis with real-time approved listings.

### Admin Management Console
- **Analytics KPI Widgets**: Reading real-time total revenue, awaiting shipments, and active promo coupon code amounts.
- **SVG Charts System**: Micro-tick hover SVG graph showing Projected Gross Sales curves.
- **Logistics Fulfillment Switcher**: Clickable carrier Dispatch pickups to ship orders and mark delivered.
- **Products Database Catalog CRUD**: Real-time modal to add, delete, or edit prices and stock numbers.
- **Promotional Coupon Editor**: Add code (e.g., `HONEYEID26` for 15% off) and spend bounds.
- **Customer Integrity Monitor**: Audit client lists and block/restore permission flags.

---

## 🛠️ Step-by-Step Deployment Instructions

To migrate this application from staging to standard production:

### 1. Environment Configurations
Deploy a `.env` file in your root folder:
```env
# Server Ingress Settings
PORT=3000
NODE_ENV=production

# Database Settings
MONGODB_URI=mongodb+srv://<user>:<pwd>@cluster.mongodb.net/honeybliss
JWT_SECRET=your_ultra_secure_pass_secret_key

# Optional CDN Assets
CLOUDINARY_URL=cloudinary://<key>:<secret>@cloud_name
```

### 2. MongoDB Production Sync Setup
To swap our fast in-memory database to a real MongoDB Atlas database:
1. Wrap server collections inside `/server.ts` into Standard Mongoose Schemas:
```typescript
import mongoose from 'mongoose';

const ProductSchema = new mongoose.Schema({
  title: String,
  price: Number,
  category: String,
  stock: Number,
  images: [String]
});
export const ProductModel = mongoose.model('Product', ProductSchema);
```
2. Connect standard mongoose inside the startup process:
```typescript
mongoose.connect(process.env.MONGODB_URI).then(() => {
  console.log('Connected to target MongoDB Cluster!');
});
```

### 3. Build & Run Standalone Bundle
Inside your container directory, execute:
```bash
# Install verified packages
npm install

# Build static SPA assets & bundle Express server CJS via esbuild
npm run build

# Start production server
npm run start
```

---
*Created with professional passion for Honeybliss Boutique Ltd, Banani, Dhaka. 🇧🇩*
