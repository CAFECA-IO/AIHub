import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import { themeInitScript } from "@/components/ThemeToggle";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "AIHub", template: "%s · AIHub" },
  description: "以單一 API Key 使用多家 AI 模型",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // Info: (20261219 - Luphia) data-theme 由下方的指令在繪製前設定，伺服器端與瀏覽器端的屬性可能不同
    <html lang="zh-Hant" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="min-h-dvh font-sans">
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
