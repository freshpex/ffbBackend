export function normalizeEmailAddress(email) {
  const normalized = String(email || "").trim().toLowerCase();
  const separator = normalized.lastIndexOf("@");

  if (separator <= 0 || separator === normalized.length - 1) return normalized;

  let local = normalized.slice(0, separator);
  let domain = normalized.slice(separator + 1).replace(/\.$/, "");

  if (domain === "googlemail.com" || domain === "gmail.com") {
    local = local.split("+", 1)[0].replaceAll(".", "");
    domain = "gmail.com";
  }

  return `${local}@${domain}`;
}

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function buildEmailIdentityQuery(email) {
  const original = String(email || "").trim().toLowerCase();
  const normalized = normalizeEmailAddress(original);

  if (normalized.endsWith("@gmail.com")) {
    const local = normalized.slice(0, -("@gmail.com".length));
    const dottedLocal = [...local].map(escapeRegex).join("\\.?");
    return {
      $or: [
        { normalizedEmail: normalized },
        { email: new RegExp(`^${dottedLocal}(?:\\+[^@]*)?@(?:gmail|googlemail)\\.com$`, "i") },
      ],
    };
  }

  return {
    $or: [
      { normalizedEmail: normalized },
      { email: original },
    ],
  };
}
