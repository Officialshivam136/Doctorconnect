import type { NextConfig } from "next";

// The browser talks to the Next origin; /api/v1 is proxied to the API so HTTP-only auth
// cookies are first-party and no tokens are ever exposed to JavaScript.
const API_ORIGIN = process.env.API_ORIGIN ?? "http://localhost:4000";

/**
 * Content-Security-Policy. Next.js emits small inline scripts, so script-src needs 'unsafe-inline' (a nonce-based policy would
 * need dynamic rendering for every page); everything else is locked down: no plugins, no framing, no foreign form targets,
 * and connections only to this site, Razorpay's checkout, and any extra origins named in CSP_CONNECT_EXTRA (the document
 * storage bucket the browser uploads to, e.g. https://my-bucket.s3.ap-south-1.amazonaws.com).
 * UNVERIFIED against a real Razorpay checkout: the origins below follow Razorpay's documentation.
 */
const dev = process.env.NODE_ENV !== "production";
const extra = (process.env.CSP_CONNECT_EXTRA ?? "").split(/[\s,]+/).filter((o) => /^https:\/\/[\w.-]+(:\d+)?$/.test(o));
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""} https://checkout.razorpay.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' ${["https://api.razorpay.com", "https://lumberjack.razorpay.com", ...extra, ...(dev ? ["ws:", "http://localhost:4000"] : [])].join(" ")}`,
  "frame-src https://api.razorpay.com https://checkout.razorpay.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const config: NextConfig = {
  poweredByHeader: false,
  distDir: process.env.NEXT_DIST_DIR || ".next", // end-to-end tests build into their own directory, pointed at the test API
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${API_ORIGIN}/api/v1/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Content-Security-Policy", value: csp },
        ],
      },
    ];
  },
};
export default config;
