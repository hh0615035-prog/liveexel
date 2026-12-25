-- Up Migration

-- Why the proxy got no usable response: a ProxyErrorCode such as BLOCKED_ADDRESS or TIMEOUT
-- (packages/contracts/src/proxy.ts). Null when the request was answered.
ALTER TABLE request_log ADD COLUMN error_code text CHECK (error_code ~ '^[A-Z][A-Z_]{0,63}$');

-- Down Migration

ALTER TABLE request_log DROP COLUMN error_code;
