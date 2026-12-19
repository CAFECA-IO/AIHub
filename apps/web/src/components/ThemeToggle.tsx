"use client";

import { useEffect, useState } from "react";

type Theme = "dark" | "light";

/** Info: (20261219 - Luphia) 在 <head> 內最先執行：把使用者上次選的主題套到 <html>，避免畫面閃一下 */
export const themeInitScript = `try{var t=localStorage.getItem("aihub_theme");if(t==="dark"||t==="light")document.documentElement.dataset.theme=t}catch(e){}`;

const current = (): Theme => {
  const set = document.documentElement.dataset.theme;
  if (set === "dark" || set === "light") return set;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
};

/** Info: (20261219 - Luphia) 深色與淺色切換。沒有選過時跟隨系統設定；選擇記在這個瀏覽器。 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => setTheme(current()), []);

  const toggle = () => {
    const next: Theme = current() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("aihub_theme", next);
    } catch {
      // Info: (20261219 - Luphia) 無法儲存時只影響這次瀏覽
    }
    setTheme(next);
  };

  const label = theme === "light" ? "切換為深色" : "切換為淺色";
  return (
    <button type="button" onClick={toggle} aria-label={label} title={label} className="btn btn-ghost btn-sm w-11 px-0 md:w-8">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {theme === "light" ? (
          <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
        ) : (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" />
          </>
        )}
      </svg>
    </button>
  );
}
