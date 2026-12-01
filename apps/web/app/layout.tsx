import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter"; // self-hosted: no build-time or runtime call to Google Fonts
import "./globals.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "DoctorConnect: find and book verified doctors in Noida", template: "%s | DoctorConnect" },
  description: "Discover doctors reviewed by our team and book appointments in Noida.",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
