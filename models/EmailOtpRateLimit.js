import mongoose from "mongoose";

const emailOtpRateLimitSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    requests: [
      {
        requestId: { type: String, required: true },
        createdAt: { type: Date, required: true },
        _id: false,
      },
    ],
    updatedAt: { type: Date, required: true },
  },
  { versionKey: false },
);

emailOtpRateLimitSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 86400 });

export default mongoose.model("EmailOtpRateLimit", emailOtpRateLimitSchema);
