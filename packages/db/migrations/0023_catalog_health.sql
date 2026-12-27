CREATE TABLE catalog_health (
  target text PRIMARY KEY,
  revision text NOT NULL,
  checked_at timestamptz,
  success_at timestamptz,
  latency_ms integer,
  reason text,
  failures integer NOT NULL DEFAULT 0,
  isolated boolean NOT NULL DEFAULT false,
  lease_until timestamptz
);
