import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Peru & Global Airspace Anomaly Radar",
  description:
    "Institutional Airspace Telemetry Monitoring, Unsupervised Flight Phase Clustering & Kinematic Anomaly Detection",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased selection:bg-blue-900/15 selection:text-blue-950">
        {children}
      </body>
    </html>
  );
}
