"use client";

/**
 * Info: (20261219 - Luphia) 開關（toggle switch）：用於立即生效的開／關設定，例如模型是否開放。
 * 以 button role="switch" 實作，狀態由 aria-checked 表達；label 是固定的名稱，不隨狀態改變。
 */
export function Switch({ checked, onChange, label, ariaLabel, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; ariaLabel?: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={ariaLabel} disabled={disabled} className="switch" onClick={() => onChange(!checked)}>
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
      <span className="switch-label">{label}</span>
    </button>
  );
}
