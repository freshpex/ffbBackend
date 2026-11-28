import { resolveMx } from "node:dns/promises";
import crypto from "crypto";
import EmailOtpRateLimit from "../models/EmailOtpRateLimit.js";
import EmailOtpVerification from "../models/EmailOtpVerification.js";
import { sendEmail } from "./emailService.js";
import { buildBrandedEmailHtml } from "./emailTemplates.js";
import { normalizeEmailAddress } from "../utils/emailIdentity.js";

const OTP_LIFETIME_MS = 10 * 60 * 1000;
const VERIFICATION_LIFETIME_MS = 30 * 60 * 1000;
const RATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_SENDS_PER_WINDOW = 3;
const MAX_VERIFICATION_ATTEMPTS = 5;

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "10minutemail.de",
  "20minutemail.com",
  "33mail.com",
  "disposablemail.com",
  "discard.email",
  "discardmail.com",
  "emailondeck.com",
  "fakeinbox.com",
  "fakemailgenerator.com",
  "getnada.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamail.org",
  "guerrillamailblock.com",
  "grr.la",
  "maildrop.cc",
  "mailinator.com",
  "mailnesia.com",
  "mintemail.com",
  "moakt.com",
  "mytemp.email",
  "nada.email",
  "sharklasers.com",
  "spam4.me",
  "temp-mail.org",
  "tempail.com",
  "tempmail.com",
  "tempmail.net",
  "tempmail.ninja",
  "tempinbox.com",
  "throwawaymail.com",
  "trashmail.com",
  "trashmail.me",
  "trashmail.net",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
]);

export class EmailOtpError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.name = "EmailOtpError";
    this.statusCode = statusCode;
  }
}

export function parseEmailAddress(value) {
  const email = String(value || "").trim().toLowerCase();
  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new EmailOtpError("Enter a valid email address.", 400);
  }

  const domain = email.slice(email.lastIndexOf("@") + 1).replace(/\.$/, "");
  if (!domain || domain.length > 253) {
    throw new EmailOtpError("Enter a valid email address.", 400);
  }

  return { email, domain, normalizedEmail: normalizeEmailAddress(email) };
}

export function isDisposableEmailDomain(domain) {
  const normalizedDomain = String(domain || "").trim().toLowerCase();
  const configuredDomains = (process.env.DISPOSABLE_EMAIL_DOMAINS || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

  return [...DISPOSABLE_EMAIL_DOMAINS, ...configuredDomains].some(
    (blockedDomain) =>
      normalizedDomain === blockedDomain ||
      normalizedDomain.endsWith(`.${blockedDomain}`),
  );
}

function getOtpSecret() {
  const secret = process.env.OTP_SECRET || process.env.JWT_SECRET;
  if (!secret) {
    throw new EmailOtpError(
      "Email verification is temporarily unavailable.",
      503,
    );
  }
  return secret;
}

function hashValue(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hashOtp(email, otp) {
  return crypto
    .createHmac("sha256", getOtpSecret())
    .update(`${email}:${otp}`)
    .digest("hex");
}

function safeHashEquals(left, right) {
  const leftBuffer = Buffer.from(String(left || ""), "hex");
  const rightBuffer = Buffer.from(String(right || ""), "hex");
  return (
    leftBuffer.length === rightBuffer.length &&
    leftBuffer.length > 0 &&
    crypto.timingSafeEqual(leftBuffer, rightBuffer)
  );
}

async function reserveRateLimit(key, requestId, now) {
  const cutoff = new Date(now.getTime() - RATE_WINDOW_MS);
  const request = { requestId, createdAt: now };
  const updatePipeline = [
    {
      $set: {
        key: { $ifNull: ["$key", { $literal: key }] },
        updatedAt: { $literal: now },
        requests: {
          $let: {
            vars: {
              recent: {
                $filter: {
                  input: { $ifNull: ["$requests", []] },
                  as: "request",
                  cond: { $gte: ["$$request.createdAt", { $literal: cutoff }] },
                },
              },
            },
            in: {
              $cond: [
                { $lt: [{ $size: "$$recent" }, MAX_SENDS_PER_WINDOW] },
                { $concatArrays: ["$$recent", [{ $literal: request }]] },
                "$$recent",
              ],
            },
          },
        },
      },
    },
  ];

  let result;
  try {
    result = await EmailOtpRateLimit.findOneAndUpdate(
      { key },
      updatePipeline,
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;
    result = await EmailOtpRateLimit.findOneAndUpdate(
      { key },
      updatePipeline,
      { new: true },
    );
  }

  const requests = result?.requests || [];
  const reserved = requests.some((entry) => entry.requestId === requestId);
  return { reserved, count: requests.length };
}

async function releaseRateLimit(key, requestId) {
  await EmailOtpRateLimit.updateOne(
    { key },
    { $pull: { requests: { requestId } } },
  );
}

async function ensureMailDomain(domain) {
  if (isDisposableEmailDomain(domain)) {
    throw new EmailOtpError(
      "Temporary email addresses are not allowed. Please use a permanent email address.",
      400,
    );
  }

  try {
    const records = await resolveMx(domain);
    if (!records.length) {
      throw new EmailOtpError(
        "This email domain cannot receive email. Please use another address.",
        400,
      );
    }
  } catch (error) {
    if (error instanceof EmailOtpError) throw error;
    if (["ENODATA", "ENOTFOUND", "EBADNAME", "EINVAL"].includes(error?.code)) {
      throw new EmailOtpError(
        "This email domain cannot receive email. Please use another address.",
        400,
      );
    }
    throw new EmailOtpError(
      "We could not validate this email domain right now. Please try again.",
      503,
    );
  }
}

export async function requestEmailOtp(emailValue, ipAddress) {
  const { email, domain, normalizedEmail } = parseEmailAddress(emailValue);
  await ensureMailDomain(domain);
  getOtpSecret();

  const now = new Date();
  const requestId = crypto.randomUUID();
  const emailKey = `email:${hashValue(normalizedEmail)}`;
  const ipKey = `ip:${hashValue(String(ipAddress || "unknown"))}`;
  const emailReservation = await reserveRateLimit(emailKey, requestId, now);

  if (!emailReservation.reserved) {
    throw new EmailOtpError(
      "You have reached the limit of 3 email verification requests in 24 hours. Please try again later.",
      429,
    );
  }

  const ipReservation = await reserveRateLimit(ipKey, requestId, now);
  if (!ipReservation.reserved) {
    await releaseRateLimit(emailKey, requestId);
    throw new EmailOtpError(
      "This IP address has reached the limit of 3 email verification requests in 24 hours. Please try again later.",
      429,
    );
  }

  const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const otpExpiresAt = new Date(now.getTime() + OTP_LIFETIME_MS);
  const verification = await EmailOtpVerification.findOneAndUpdate(
    { emailKey: normalizedEmail },
    {
      $set: {
        email,
        normalizedEmail,
        otpHash: hashOtp(normalizedEmail, otp),
        otpExpiresAt,
        attempts: 0,
        verifiedAt: null,
        verificationTokenHash: null,
        verificationExpiresAt: null,
        consumedAt: null,
        expiresAt: otpExpiresAt,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  const delivery = await sendEmail({
    to: email,
    subject: "Your FFB email verification code",
    text: `Your FFB email verification code is ${otp}. It expires in 10 minutes. If you did not request this, you can ignore this email.`,
    html: buildBrandedEmailHtml({
      title: "Verify your email",
      preheader: "Your email verification code",
      message: `Use this verification code to complete your sign-up:\n\n${otp}\n\nThe code expires in 10 minutes. If you did not request this, you can ignore this email.`,
    }),
    customId: "signup-email-verification",
  });

  if (!delivery.ok) {
    await EmailOtpVerification.deleteOne({
      _id: verification._id,
      otpHash: hashOtp(normalizedEmail, otp),
    });
    throw new EmailOtpError(
      "We could not send the verification email right now. Please try again later.",
      503,
    );
  }

  return {
    expiresInSeconds: OTP_LIFETIME_MS / 1000,
    remainingRequests: Math.max(
      0,
      MAX_SENDS_PER_WINDOW -
        Math.max(emailReservation.count, ipReservation.count),
    ),
  };
}

export async function verifyEmailOtp(emailValue, suppliedOtp) {
  const { normalizedEmail } = parseEmailAddress(emailValue);
  const otp = String(suppliedOtp || "").trim();

  if (!/^\d{6}$/.test(otp)) {
    throw new EmailOtpError("Enter the 6-digit verification code.", 400);
  }

  const now = new Date();
  const verification = await EmailOtpVerification.findOne({
    emailKey: normalizedEmail,
    otpExpiresAt: { $gt: now },
    expiresAt: { $gt: now },
  });

  if (!verification || verification.verifiedAt) {
    throw new EmailOtpError(
      "The code is incorrect or has expired. Request a new code and try again.",
      400,
    );
  }

  if (verification.attempts >= MAX_VERIFICATION_ATTEMPTS) {
    throw new EmailOtpError(
      "Too many incorrect attempts. Request a new verification code.",
      429,
    );
  }

  if (!safeHashEquals(hashOtp(normalizedEmail, otp), verification.otpHash)) {
    await EmailOtpVerification.updateOne(
      {
        _id: verification._id,
        verifiedAt: null,
        attempts: { $lt: MAX_VERIFICATION_ATTEMPTS },
      },
      { $inc: { attempts: 1 } },
    );
    throw new EmailOtpError(
      "The code is incorrect or has expired. Request a new code and try again.",
      400,
    );
  }

  const verificationToken = crypto.randomBytes(32).toString("hex");
  const verificationExpiresAt = new Date(
    now.getTime() + VERIFICATION_LIFETIME_MS,
  );
  const updated = await EmailOtpVerification.findOneAndUpdate(
    {
      _id: verification._id,
      otpHash: verification.otpHash,
      otpExpiresAt: { $gt: now },
      attempts: { $lt: MAX_VERIFICATION_ATTEMPTS },
      verifiedAt: null,
    },
    {
      $set: {
        verifiedAt: now,
        verificationTokenHash: hashValue(verificationToken),
        verificationExpiresAt,
        expiresAt: verificationExpiresAt,
      },
      $unset: { otpHash: 1 },
    },
    { new: true },
  );

  if (!updated) {
    throw new EmailOtpError(
      "The code could not be verified. Request a new code and try again.",
      400,
    );
  }

  return {
    verificationToken,
    expiresInSeconds: VERIFICATION_LIFETIME_MS / 1000,
  };
}

export async function consumeEmailVerification(emailValue, tokenValue) {
  const { normalizedEmail } = parseEmailAddress(emailValue);
  const token = String(tokenValue || "");
  if (!/^[a-f\d]{64}$/i.test(token)) return false;

  const now = new Date();
  const result = await EmailOtpVerification.updateOne(
    {
      emailKey: normalizedEmail,
      normalizedEmail,
      verificationTokenHash: hashValue(token),
      verifiedAt: { $ne: null },
      verificationExpiresAt: { $gt: now },
      consumedAt: null,
    },
    { $set: { consumedAt: now } },
  );
  return result.modifiedCount === 1;
}

export const __testables = {
  DISPOSABLE_EMAIL_DOMAINS,
  MAX_SENDS_PER_WINDOW,
  OTP_LIFETIME_MS,
  RATE_WINDOW_MS,
  VERIFICATION_LIFETIME_MS,
  hashOtp,
  isDisposableEmailDomain,
  parseEmailAddress,
  safeHashEquals,
};
