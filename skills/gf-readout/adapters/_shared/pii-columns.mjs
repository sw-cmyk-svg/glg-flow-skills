// adapters/_shared/pii-columns.mjs — the person-identifying column denylist.
//
// Shared by the dimension registry gate (tools/validate-dimensions.mjs) and the
// aggregate-export guard (tools/aggregate-export.mjs). Pure, no I/O and no
// dependencies, so a packaged skill can bundle it on its own.

// --- The PII denylist (in CODE — the capability==boundary guarantee) -----------
//
// A breakdown column that names or re-identifies a person. Two layers, exactly
// like endpoint-guard's rawEndpoints + rawSubstringRe, plus a word check:
//   (1) exact known-PII column names,
//   (2) a substring regex catching variants / near-misses, and
//   (3) the words of a compound name (see PII_WORDS below).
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


// (3) Compound names (P14, F27). The regex's \b doesn't split on `_` or camelCase, so
// `user_email`, `userEmail`, `customer_phone_number` and `billing_address` passed as
// safe. Layer 3 splits a name into words (snake, kebab, dot, camelCase) and checks the
// words: one word that identifies a person on its own, or two adjacent words that do.
// `name` and `mobile` alone are NOT words here: `campaign_name`, `item_name` and GA4's
// `device.mobile_brand_name` are legitimate cuts. Only the pairs (first_name, user_name,
// mobile_number…) are. Deliberately conservative: `ip_country` is denied too.
export const PII_WORDS = new Set([
  'email', 'emails', 'emailaddress', 'phone', 'phonenumber', 'msisdn',
  'ip', 'ipaddr', 'ipaddress', 'ipv4', 'ipv6', 'address', 'postcode', 'zipcode', 'zip',
  'ssn', 'passport', 'iban', 'dob', 'birthdate', 'birthday', 'birth',
  'latitude', 'longitude', 'lat', 'lng', 'username', 'firstname', 'lastname', 'fullname',
  'surname', 'userid', 'personid', 'customerid', 'accountid', 'visitorid', 'deviceid',
  'imei', 'idfa', 'gaid'
]);
const PERSON = '(user|person|account|customer|device|visitor|client|distinct|anonymous|session|member|player|subscriber|contact|lead|patient|pseudo)';
const PII_PAIRS = [
  new RegExp(`^${PERSON} (id|uuid|guid|key)$`),
  /^(first|last|full|given|family|middle|user|display|maiden|contact) name$/,
  /^e mail$/,
  /^(mobile|cell) (number|phone|no)$/,
  /^(national|tax|social|government|driver) (id|number)$/,
  /^(postal|post|zip) code$/,
  /^(card|credit|account|bank) number$/,
  /^of birth$/
];

/** A column name as lower-case words: `userEmail-2` -> ['user', 'email', '2']. */
export function columnWords(column) {
  return String(column || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** True if a column name is person-identifying per the code denylist. */
export function isPiiColumn(column) {
  const c = String(column || '').trim().toLowerCase();
  if (!c) return false;
  if (PII_COLUMN_NAMES.has(c)) return true;
  if (PII_SUBSTRING_RE.test(c)) return true;
  const words = columnWords(column);
  if (words.some((w) => PII_WORDS.has(w) || /email/.test(w))) return true;
  for (let i = 0; i + 1 < words.length; i++) {
    const pair = `${words[i]} ${words[i + 1]}`;
    if (PII_PAIRS.some((re) => re.test(pair))) return true;
  }
  return false;
}
