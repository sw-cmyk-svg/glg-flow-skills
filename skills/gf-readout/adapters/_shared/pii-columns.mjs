// adapters/_shared/pii-columns.mjs — the person-identifying column denylist.
//
// Shared by the dimension registry gate (tools/validate-dimensions.mjs) and the
// aggregate-export guard (tools/aggregate-export.mjs). Pure, no I/O and no
// dependencies, so a packaged skill can bundle it on its own.

// --- The PII denylist (in CODE — the capability==boundary guarantee) -----------
//
// A breakdown column that names or re-identifies a person. Two layers, exactly
// like endpoint-guard's rawEndpoints + rawSubstringRe:
//   (1) exact known-PII column names, and
//   (2) a substring regex catching variants / near-misses.
// A registered dimension whose `column` trips either layer is DENIED, regardless
// of what the registry says. This is why an operator cannot "just add email".
export const PII_COLUMN_NAMES = new Set([
  'email', 'e_mail', 'email_address',
  'user_id', 'userid', 'person_id', 'personid', 'distinct_id', 'account_id',
  'customer_id', 'device_id', 'anonymous_id', 'visitor_id', 'client_id',
  'name', 'full_name', 'first_name', 'last_name', 'username',
  'phone', 'phone_number', 'msisdn',
  'ip', 'ip_address', 'ipaddr',
  'ssn', 'national_id', 'passport', 'tax_id',
  'address', 'street_address', 'postcode', 'zip', 'zipcode',
  'dob', 'date_of_birth', 'lat', 'lng', 'latitude', 'longitude'
]);

// Catches variants the exact set misses: user_id / userId / user-id, e-mail,
// ip_addr, phone_no, person_uuid, etc. Word-boundary anchored so legitimate
// non-PII columns (e.g. "campaign", "plan_tier", "region") don't trip it.
export const PII_SUBSTRING_RE =
  /\b(e[-_ ]?mail|(user|person|account|customer|device|visitor|client|distinct|anonymous|session)[-_ ]?(id|uuid|guid)|\bip(?:[-_ ]?addr(?:ess)?)?\b|phone|msisdn|\bssn\b|passport|national[-_ ]?id|first[-_ ]?name|last[-_ ]?name|full[-_ ]?name|\busername\b|date[-_ ]?of[-_ ]?birth|\bdob\b|street[-_ ]?address|\blatitude\b|\blongitude\b)\b/i;


/** True if a column name is person-identifying per the code denylist. */
export function isPiiColumn(column) {
  const c = String(column || '').trim().toLowerCase();
  if (!c) return false;
  if (PII_COLUMN_NAMES.has(c)) return true;
  return PII_SUBSTRING_RE.test(c);
}
