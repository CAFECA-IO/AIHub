"use client";
import { useState } from "react";
export function PeriodPicker({ range, options, from, to }: { range: string; options: [string, string][]; from: string; to: string }) {
  const [value, set] = useState(range);
  return (
    <>
      <label className="label flex flex-col gap-1.5">
        期間
        <select className="input" name="range" value={value} onChange={(e) => set(e.target.value)}>
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      {value === "custom" && (
        <>
          {[
            ["from", "開始", from],
            ["to", "結束", to],
          ].map(([name, label, d]) => (
            <label key={name} className="label flex flex-col gap-1.5">
              {label}
              <input className="input" required type="date" name={name} defaultValue={d} />
            </label>
          ))}
        </>
      )}
    </>
  );
}
