"use client";

export function LogoutButton() {
  const onClick = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.assign("/");
  };
  return (
    <button type="button" onClick={onClick} className="text-sm text-zinc-500 underline-offset-4 hover:text-zinc-900 hover:underline dark:hover:text-zinc-100">
      登出
    </button>
  );
}
