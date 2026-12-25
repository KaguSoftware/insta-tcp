import type { Metadata, Viewport } from "next";
import { Shell } from "@/features/shared/Shell";
import { fontVariables } from "@/lib/fonts";
import "./globals.css";

export const metadata: Metadata = {
  description: "Turn Instagram posts and YouTube videos into text on this computer.",
};

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: "#121211",
};

// Runs before paint so the theme, the text size and the desktop title bar never jump.
const settings = `(()=>{var d=document.documentElement,t,n;try{t=localStorage.getItem("theme");n=localStorage.getItem("read-size")}catch{}d.dataset.theme=t==="light"||(t==="system"&&!matchMedia("(prefers-color-scheme: dark)").matches)?"light":"dark";var s=[18,19.5,21,23,25.5][n];if(s)d.style.setProperty("--read-size",s+"px");var m=document.querySelector('meta[name="theme-color"]');if(m)m.content=d.dataset.theme==="dark"?"#121211":"#f7f7f5";var p=window.insa&&window.insa.platform;if(p)d.dataset.desktop=p;try{if(localStorage.getItem("side")==="rail")d.dataset.side="rail"}catch{}})()`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${fontVariables} antialiased`} suppressHydrationWarning>
      <head>
        {/* With the cookie, or the phone gateway refuses it. */}
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
      </head>
      <body>
        <script dangerouslySetInnerHTML={{ __html: settings }} />
        {/* Moves the desktop window. Not shown anywhere else. */}
        <div data-titlebar aria-hidden="true" />
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
