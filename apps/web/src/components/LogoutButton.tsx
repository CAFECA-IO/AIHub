"use client";

export function LogoutButton() {
  const onClick = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.assign("/");
  };
  return (
    <button type="button" onClick={onClick} className="btn btn-ghost btn-sm">
      登出
    </button>
  );
}
