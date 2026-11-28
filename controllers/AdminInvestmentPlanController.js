import mongoose from "mongoose";
import Investment from "../models/Investment.js";
import InvestmentPlan from "../models/InvestmentPlan.js";
import Transaction from "../models/Transaction.js";
import { ApiError } from "../middleware/errorHandler.js";
import logger from "../middleware/logger.js";

const editableFields = [
  "name",
  "description",
  "statement",
  "minimumInvestment",
  "maximumInvestment",
  "annualInterestRate",
  "durationDays",
  "payoutFrequency",
  "riskLevel",
  "earlyWithdrawalAllowed",
  "earlyWithdrawalFee",
  "compounding",
  "currency",
  "isPromoted",
  "tags",
  "category",
  "image",
  "availableToNewUsers",
  "kycRequired",
];

const normalizePlanInput = (body, { partial = false } = {}) => {
  const input = {};
  for (const field of editableFields) {
    if (body[field] !== undefined) input[field] = body[field];
  }

  if (typeof input.tags === "string") {
    input.tags = input.tags
      .split(/\r?\n/)
      .map((tag) => tag.trim())
      .filter(Boolean);
  }

  if (!partial) {
    for (const field of [
      "name",
      "description",
      "statement",
      "minimumInvestment",
      "annualInterestRate",
      "durationDays",
      "riskLevel",
    ]) {
      if (input[field] === undefined || input[field] === "") {
        throw new ApiError(`${field} is required`, 400, "validation_error");
      }
    }
  }

  for (const field of ["name", "description", "statement"]) {
    if (
      input[field] !== undefined &&
      (typeof input[field] !== "string" || !input[field].trim())
    ) {
      throw new ApiError(`${field} must be a non-empty string`, 400, "validation_error");
    }
  }

  for (const field of [
    "minimumInvestment",
    "maximumInvestment",
    "annualInterestRate",
    "durationDays",
    "earlyWithdrawalFee",
  ]) {
    if (input[field] !== undefined && input[field] !== "") {
      input[field] = Number(input[field]);
      if (!Number.isFinite(input[field]) || input[field] < 0) {
        throw new ApiError(`${field} must be a non-negative number`, 400, "validation_error");
      }
    } else if (input[field] === "") {
      input[field] = undefined;
    }
  }

  if (input.minimumInvestment !== undefined && input.minimumInvestment <= 0) {
    throw new ApiError("minimumInvestment must be greater than zero", 400, "validation_error");
  }
  if (input.durationDays !== undefined && (!Number.isInteger(input.durationDays) || input.durationDays < 1)) {
    throw new ApiError("durationDays must be a positive whole number", 400, "validation_error");
  }
  if (
    input.maximumInvestment !== undefined &&
    input.maximumInvestment !== null &&
    input.minimumInvestment !== undefined &&
    input.maximumInvestment < input.minimumInvestment
  ) {
    throw new ApiError("maximumInvestment must be at least minimumInvestment", 400, "validation_error");
  }
  if (input.annualInterestRate !== undefined && input.annualInterestRate > 1000) {
    throw new ApiError("annualInterestRate cannot exceed 1000%", 400, "validation_error");
  }
  if (
    input.riskLevel !== undefined &&
    !["low", "medium", "high"].includes(input.riskLevel)
  ) {
    throw new ApiError("riskLevel must be low, medium, or high", 400, "validation_error");
  }
  if (
    input.payoutFrequency !== undefined &&
    !["daily", "weekly", "monthly", "quarterly", "annually", "maturity"].includes(input.payoutFrequency)
  ) {
    throw new ApiError("Invalid payoutFrequency", 400, "validation_error");
  }

  return input;
};

const forfeitActiveInvestments = async (plan, reason, session) => {
  const activeInvestments = await Investment.find({
    planId: String(plan._id),
    status: "active",
  }).session(session);
  const closedAt = new Date();

  for (const investment of activeInvestments) {
    investment.status = "cancelled";
    investment.endDate = closedAt;
    investment.closedAt = closedAt;
    investment.closureReason = reason;
    investment.totalReturns = 0;
    await investment.save({ session });
  }

  if (activeInvestments.length) {
    await Transaction.insertMany(
      activeInvestments.map((investment) => ({
        user: investment.user,
        type: "investment",
        amount: 0,
        currency: plan.currency || "USD",
        status: "completed",
        method: "system",
        reference: investment._id.toString(),
        description: `Investment principal forfeited: ${reason}`,
        metadata: {
          action: "admin_plan_forfeiture",
          investmentId: investment._id.toString(),
          planId: String(plan._id),
          forfeitedPrincipal: investment.amount,
        },
        processedAt: closedAt,
      })),
      { session },
    );
  }

  return activeInvestments.reduce((total, investment) => total + investment.amount, 0);
};

export const listInvestmentPlans = async (req, res) => {
  const [plans, activity] = await Promise.all([
    InvestmentPlan.find().sort({ updatedAt: -1 }).lean(),
    Investment.aggregate([
      { $match: { status: "active" } },
      {
        $group: {
          _id: "$planId",
          activeInvestments: { $sum: 1 },
          activePrincipal: { $sum: "$amount" },
        },
      },
    ]),
  ]);
  const activityByPlanId = new Map(
    activity.map((item) => [String(item._id), item]),
  );
  const plansWithActivity = plans.map((plan) => ({
    ...plan,
    ...(activityByPlanId.get(String(plan._id)) || {
      activeInvestments: 0,
      activePrincipal: 0,
    }),
  }));
  res.status(200).json({ success: true, data: plansWithActivity });
};

export const createInvestmentPlan = async (req, res) => {
  const planData = normalizePlanInput(req.body);
  const plan = await InvestmentPlan.create({
    ...planData,
    status: "draft",
    isActive: false,
    createdBy: req.user._id,
    updatedBy: req.user._id,
  });
  res.status(201).json({ success: true, data: plan });
};

export const saveInvestmentPlanDraft = async (req, res) => {
  const plan = await InvestmentPlan.findById(req.params.id);
  if (!plan) throw new ApiError("Investment plan not found", 404, "not_found");
  if (plan.status === "closed" || plan.isActive === false && plan.status !== "draft") {
    throw new ApiError("Closed plans cannot be edited", 400, "plan_closed");
  }

  const changes = normalizePlanInput(req.body, { partial: true });
  normalizePlanInput({
    ...plan.toObject(),
    ...(plan.pendingChanges || {}),
    ...changes,
  });
  if (plan.status === "draft") {
    Object.assign(plan, changes);
  } else {
    plan.pendingChanges = { ...(plan.pendingChanges || {}), ...changes };
  }
  plan.updatedBy = req.user._id;
  await plan.save();
  res.status(200).json({ success: true, data: plan });
};

export const publishInvestmentPlan = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const plan = await InvestmentPlan.findById(req.params.id).session(session);
    if (!plan) throw new ApiError("Investment plan not found", 404, "not_found");
    if (plan.status === "closed") {
      throw new ApiError("Closed plans cannot be published", 400, "plan_closed");
    }

    let forfeitedPrincipal = 0;
    if (plan.status !== "draft" && Object.keys(plan.pendingChanges || {}).length) {
      normalizePlanInput({
        ...plan.toObject(),
        ...plan.pendingChanges,
      });
      forfeitedPrincipal = await forfeitActiveInvestments(
        plan,
        "Investment plan terms were changed by an administrator",
        session,
      );
      Object.assign(plan, plan.pendingChanges);
      plan.pendingChanges = undefined;
    } else {
      normalizePlanInput(plan.toObject());
    }

    plan.status = "published";
    plan.isActive = true;
    plan.availableToNewUsers = true;
    plan.updatedBy = req.user._id;
    await plan.save({ session });
    await session.commitTransaction();

    logger.info(
      `Admin ${req.user.email} published investment plan ${plan._id}; forfeited principal: ${forfeitedPrincipal}`,
    );
    res.status(200).json({
      success: true,
      data: plan,
      forfeitedPrincipal,
    });
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
};

export const closeInvestmentPlan = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const plan = await InvestmentPlan.findById(req.params.id).session(session);
    if (!plan) throw new ApiError("Investment plan not found", 404, "not_found");
    if (plan.status === "closed") {
      await session.abortTransaction();
      return res.status(200).json({ success: true, data: plan, forfeitedPrincipal: 0 });
    }

    const reason = "Investment plan was closed by an administrator";
    const forfeitedPrincipal =
      plan.status === "published"
        ? await forfeitActiveInvestments(plan, reason, session)
        : 0;

    plan.status = "closed";
    plan.isActive = false;
    plan.availableToNewUsers = false;
    plan.pendingChanges = undefined;
    plan.closedAt = new Date();
    plan.closedBy = req.user._id;
    plan.updatedBy = req.user._id;
    await plan.save({ session });
    await session.commitTransaction();

    logger.info(
      `Admin ${req.user.email} closed investment plan ${plan._id}; forfeited principal: ${forfeitedPrincipal}`,
    );
    res.status(200).json({ success: true, data: plan, forfeitedPrincipal });
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
};
