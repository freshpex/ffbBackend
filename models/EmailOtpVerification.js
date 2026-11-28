import mongoose from "mongoose";

const emailOtpVerificationSchema = new mongoose.Schema(
  {
    emailKey: { type: String, required: true, unique: true },
    email: { type: String, required: true },
    normalizedEmail: { type: String, required: true },
    otpHash: { type: String, required: true },
    otpExpiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    verifiedAt: { type: Date, default: null },
    verificationTokenHash: { type: String, default: null },
    verificationExpiresAt: { type: Date, default: null },
    consumedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

emailOtpVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model(
  "EmailOtpVerification",
  emailOtpVerificationSchema,
);
