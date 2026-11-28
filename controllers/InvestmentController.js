import Investment from "../models/Investment.js";
import User from "../models/User.js";
import Transaction from "../models/Transaction.js";
import InvestmentPlan from "../models/InvestmentPlan.js";
import mongoose from "mongoose";
import logger from "../middleware/logger.js";
import { ApiError } from "../middleware/errorHandler.js";

export const resolvePlanReturnRate = (plan, investment) => {
  if (investment && typeof investment.returnRate === "number") {
    return investment.returnRate;
  }
  if (plan && typeof plan.returnRate === "number") {
    return plan.returnRate;
  }
  if (plan && typeof plan.roi === "number") {
    return plan.roi;
  }
  if (plan?.annualInterestRate && plan?.durationDays) {
    return Number(
      ((Number(plan.annualInterestRate) * Number(plan.durationDays)) / 365).toFixed(6),
    );
  }
  return 0;
};

export const calculateROIAmount = (amount, plan, investment) => {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) return 0;

  const rate = resolvePlanReturnRate(plan, investment);
  return Number(((rate / 100) * numericAmount).toFixed(2));
};

const toPublicPlan = (plan) => {
  const duration = Number(plan.durationDays || plan.duration);
  const returnRate = resolvePlanReturnRate(plan);
  const minAmount = Number(plan.minimumInvestment ?? plan.minAmount);
  return {
    id: String(plan._id || plan.id),
    name: plan.name,
    description: plan.description,
    statement: plan.statement || "",
    minAmount,
    maxAmount: plan.maximumInvestment ?? plan.maxAmount ?? null,
    duration,
    annualInterestRate: Number(plan.annualInterestRate || 0),
    returnRate,
    roi: returnRate,
    roiAmount: calculateROIAmount(minAmount, { returnRate }),
    payoutFrequency: plan.payoutFrequency || "maturity",
    riskLevel: plan.riskLevel,
    earlyWithdrawalAllowed: Boolean(plan.earlyWithdrawalAllowed),
    earlyWithdrawalFee: Number(plan.earlyWithdrawalFee || 0),
    compounding: Boolean(plan.compounding),
    currency: plan.currency || "USD",
    features: plan.tags || [],
    category: plan.category || "fixed",
    isPromoted: Boolean(plan.isPromoted),
    isActive:
      (plan.status === "published" || plan.status === undefined) &&
      plan.isActive !== false &&
      plan.availableToNewUsers !== false,
  };
};

// Get all investment plans
export const getInvestmentPlans = async (req, res) => {
  try {
    const plans = await InvestmentPlan.find({
      $and: [
        { $or: [{ status: "published" }, { status: { $exists: false } }] },
        { isActive: { $ne: false } },
        { availableToNewUsers: { $ne: false } },
      ],
    }).sort({ isPromoted: -1, createdAt: -1 });
    return res.status(200).json({
      success: true,
      data: plans.map(toPublicPlan),
    });
  } catch (error) {
    console.error("Error fetching investment plans:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch investment plans",
      error: error.message,
    });
  }
};

// Get specific investment plan
export const getInvestmentPlanById = async (req, res, next) => {
  try {
    const plan = mongoose.isValidObjectId(req.params.id)
      ? await InvestmentPlan.findOne({
          _id: req.params.id,
          $or: [{ status: "published" }, { status: { $exists: false } }],
        })
      : null;
    if (!plan) {
      throw new ApiError("Investment plan not found", 404, "not_found");
    }
    res.status(200).json({
      success: true,
      data: toPublicPlan(plan),
    });
  } catch (error) {
    logger.error(`Error fetching investment plan ${req.params.id}:`, error);
    next(error);
  }
};

export const getUserInvestments = async (req, res) => {
  try {
    const userId = req.user.id;

    const [investments, plans] = await Promise.all([
      Investment.find({ user: userId }).sort({
      createdAt: -1,
      }),
      InvestmentPlan.find().lean(),
    ]);
    const planById = new Map(plans.map((plan) => [String(plan._id), plan]));

    const processedInvestments = investments.map((investment) => {
      const investmentObj = investment.toObject();

      const plan = planById.get(String(investment.planId));
      investmentObj.planName =
        investment.planName || plan?.name || "Investment plan";
      const resolvedReturnRate = resolvePlanReturnRate(plan, investment);
      investmentObj.returnRate = resolvedReturnRate;
      investmentObj.roi = resolvedReturnRate;
      investmentObj.roiAmount = calculateROIAmount(
        investment.amount,
        plan,
        investment,
      );
      investmentObj.statement = investment.planStatement || plan?.statement || "";

      if (investment.status === "active") {
        const currentDate = new Date();
        const startDate = new Date(investment.startDate);
        const endDate = new Date(investment.endDate);
        const totalDuration = endDate - startDate;
        const elapsedDuration = currentDate - startDate;

        // Progress percentage
        const progress = Math.min(
          Math.round((elapsedDuration / totalDuration) * 100),
          100,
        );
        investmentObj.progress = progress;

        // Expected return at maturity
        const expectedReturn = calculateROIAmount(
          investment.amount,
          plan,
          investment,
        );
        investmentObj.expectedReturn = expectedReturn;

        // Current value based on progress
        const proRatedReturn = expectedReturn * (progress / 100);
        investmentObj.currentValue = investment.amount + proRatedReturn;
      }
      // Completed investments, calculate return amount
      else if (investment.status === "completed") {
        investmentObj.returnAmount =
          investment.totalReturns ||
          calculateROIAmount(investment.amount, plan, investment);
      }

      return investmentObj;
    });

    // Separate active and completed investments
    const active = processedInvestments.filter(
      (inv) => inv.status === "active" || inv.status === "pending",
    );

    const history = processedInvestments.filter(
      (inv) => inv.status === "completed" || inv.status === "cancelled",
    );

    // Calculate statistics
    const totalInvested = processedInvestments.reduce(
      (sum, inv) => sum + inv.amount,
      0,
    );
    const totalEarnings = processedInvestments
      .filter((inv) => inv.status === "completed")
      .reduce((sum, inv) => sum + (inv.returnAmount || 0), 0);

    return res.status(200).json({
      success: true,
      data: {
        active,
        history,
        statistics: {
          totalInvested,
          totalEarnings,
          activeCount: active.length,
          historyCount: history.length,
        },
      },
    });
  } catch (error) {
    console.error("Error fetching user investments:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to fetch investments",
      error: error.message,
    });
  }
};

// Create a new investment
export const createInvestment = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { planId, amount } = req.body;

    // Validate plan
    const plan = mongoose.isValidObjectId(planId)
      ? await InvestmentPlan.findOne({
          _id: planId,
          $and: [
            { $or: [{ status: "published" }, { status: { $exists: false } }] },
            { isActive: { $ne: false } },
            { availableToNewUsers: { $ne: false } },
          ],
        }).session(session)
      : null;
    if (!plan) {
      throw new ApiError("Invalid investment plan", 400, "validation_error");
    }
    const publicPlan = toPublicPlan(plan);

    // Validate amount
    if (
      !amount ||
      amount < publicPlan.minAmount ||
      (publicPlan.maxAmount && amount > publicPlan.maxAmount)
    ) {
      throw new ApiError(
        `Investment amount must be between ${publicPlan.minAmount} and ${publicPlan.maxAmount || "unlimited"}`,
        400,
        "validation_error",
      );
    }

    // Check if user has enough balance
    const user = await User.findById(req.user._id).session(session);
    if (!user) {
      throw new ApiError("User not found", 404, "not_found");
    }
    if (user.balance < amount) {
      throw new ApiError("Insufficient balance", 400, "insufficient_balance");
    }

    const planLock = await InvestmentPlan.updateOne(
      {
        _id: plan._id,
        $and: [
          { $or: [{ status: "published" }, { status: { $exists: false } }] },
          { isActive: { $ne: false } },
          { availableToNewUsers: { $ne: false } },
        ],
      },
      { $inc: { activityRevision: 1 } },
      { session },
    );
    if (planLock.modifiedCount !== 1) {
      throw new ApiError("This investment plan is no longer available", 409, "plan_inactive");
    }

    // Calculate investment details
    const startDate = new Date();
    const endDate = new Date();
    endDate.setDate(endDate.getDate() + publicPlan.duration);

    // Create investment
    const resolvedReturnRate = publicPlan.returnRate;
    const expectedReturn = calculateROIAmount(amount, publicPlan);
    const investment = new Investment({
      user: user._id,
      planId: String(plan._id),
      planName: plan.name,
      planStatement: plan.statement,
      amount: amount,
      returnRate: resolvedReturnRate,
      duration: publicPlan.duration,
      startDate,
      endDate,
      status: "active",
    });

    await investment.save({ session });

    await User.findByIdAndUpdate(
      user._id,
      { $inc: { balance: -amount } },
      { session },
    );

    // Create transaction record
    const transaction = new Transaction({
      user: user._id,
      type: "investment",
      amount: -amount,
      currency: "USD",
      status: "completed",
      method: "internal",
      description: `Investment in ${plan.name}`,
      reference: investment._id.toString(),
      processedAt: new Date(),
    });

    await transaction.save({ session });

    await session.commitTransaction();

    res.status(201).json({
      success: true,
      message: "Investment created successfully",
      data: {
        ...investment.toObject(),
        id: investment._id,
        planName: plan.name,
        statement: plan.statement,
        roi: resolvedReturnRate,
        roiAmount: expectedReturn,
        expectedReturn,
      },
    });
  } catch (error) {
    await session.abortTransaction();
    logger.error("Error creating investment:", error);
    next(error);
  } finally {
    session.endSession();
  }
};

// Get specific investment details
export const getInvestmentById = async (req, res, next) => {
  try {
    const investment = await Investment.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!investment) {
      throw new ApiError("Investment not found", 404, "not_found");
    }

    const plan = mongoose.isValidObjectId(investment.planId)
      ? await InvestmentPlan.findById(investment.planId)
      : null;
    const resolvedReturnRate = resolvePlanReturnRate(plan, investment);

    res.status(200).json({
      success: true,
      data: {
        ...investment.toObject(),
        planName: investment.planName || plan?.name || "Investment plan",
        statement: investment.planStatement || plan?.statement || "",
        returnRate: resolvedReturnRate,
        roi: plan?.roi ?? resolvedReturnRate,
        roiAmount: calculateROIAmount(investment.amount, plan, investment),
        expectedReturn: calculateROIAmount(investment.amount, plan, investment),
      },
    });
  } catch (error) {
    logger.error(`Error fetching investment ${req.params.id}:`, error);
    next(error);
  }
};

// Update or create this function to handle statistics properly
export const getInvestmentStatistics = async (req, res) => {
  try {
    // Get the user ID from the authenticated user
    const userId = req.user.id;

    // Query investments for this user using the correct field name 'user'
    const investments = await Investment.find({ user: userId });

    // Calculate statistics
    const totalInvestments = investments.length;
    const activeInvestments = investments.filter(
      (inv) => inv.status === "active",
    ).length;
    const totalInvested = investments.reduce((sum, inv) => sum + inv.amount, 0);
    const totalReturns = investments.reduce(
      (sum, inv) => sum + (inv.totalReturns || 0),
      0,
    );

    // Return statistics as an object
    res.status(200).json({
      success: true,
      data: {
        totalInvestments,
        activeInvestments,
        totalInvested,
        totalReturns,
        roi: totalInvested > 0 ? (totalReturns / totalInvested) * 100 : 0,
      },
    });
  } catch (error) {
    console.error("Error fetching investment statistics:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch investment statistics",
      error: error.message,
    });
  }
};

// Cancel investment function
export const cancelInvestment = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { id } = req.params;

    const investment = await Investment.findOne({
      _id: id,
      user: req.user._id,
      status: "active",
    }).session(session);

    if (!investment) {
      throw new ApiError("Active investment not found", 404, "not_found");
    }

    investment.status = "cancelled";
    await investment.save({ session });

    const refundAmount = investment.amount;

    await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { balance: refundAmount } },
      { session },
    );

    const transaction = new Transaction({
      user: req.user._id,
      type: "investment",
      amount: refundAmount,
      currency: "USD",
      status: "completed",
      method: "system",
      description: `Refund for cancelled investment: ${investment.planId}`,
      reference: investment._id.toString(),
      metadata: {
        action: "refund",
        investmentId: investment._id.toString(),
      },
      processedAt: new Date(),
    });

    await transaction.save({ session });

    await session.commitTransaction();

    res.status(200).json({
      success: true,
      message: "Investment cancelled successfully",
      data: {
        refundAmount,
        investment,
      },
    });
  } catch (error) {
    await session.abortTransaction();
    logger.error("Error cancelling investment:", error);
    next(error);
  } finally {
    session.endSession();
  }
};

// Withdraw investment function (early withdrawal)
export const withdrawInvestment = async (req, res, next) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { id } = req.params;

    // Find the investment and ensure it belongs to the user
    const investment = await Investment.findOne({
      _id: id,
      user: req.user._id,
      status: "active",
    }).session(session);

    if (!investment) {
      throw new ApiError("Active investment not found", 404, "not_found");
    }

    const plan = mongoose.isValidObjectId(investment.planId)
      ? await InvestmentPlan.findById(investment.planId).session(session)
      : null;
    const resolvedReturnRate = resolvePlanReturnRate(plan, investment);

    // Calculate current value based on time elapsed
    const currentDate = new Date();
    const startDate = new Date(investment.startDate);
    const endDate = new Date(investment.endDate);
    const totalDuration = endDate - startDate;
    const elapsedDuration = currentDate - startDate;
    const progressPercentage = Math.min(
      Math.max(elapsedDuration / totalDuration, 0),
      1,
    );

    // Calculate returns (pro-rated based on time invested)
    const principalAmount = investment.amount;
    const fullReturnAmount = calculateROIAmount(
      principalAmount,
      plan,
      investment,
    );
    const proRatedReturn = fullReturnAmount * progressPercentage;
    const withdrawalAmount = principalAmount + proRatedReturn;

    // Update investment status
    investment.status = "completed";
    investment.totalReturns = proRatedReturn;
    investment.returnRate = resolvedReturnRate;
    investment.endDate = currentDate;
    await investment.save({ session });

    // Add the withdrawal amount to user's balance
    await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { balance: withdrawalAmount } },
      { session },
    );

    // Create transaction record for the withdrawal
    const transaction = new Transaction({
      user: req.user._id,
      type: "investment",
      amount: withdrawalAmount,
      currency: "USD",
      status: "completed",
      method: "system",
      description: `Early withdrawal from investment: ${investment.planId} (principal + pro-rated returns)`,
      reference: investment._id.toString(),
      metadata: {
        action: "early_withdrawal",
        investmentId: investment._id.toString(),
      },
      processedAt: new Date(),
    });

    await transaction.save({ session });

    await session.commitTransaction();

    res.status(200).json({
      success: true,
      message: "Investment withdrawn successfully",
      data: {
        principalAmount,
        returnAmount: proRatedReturn,
        totalAmount: withdrawalAmount,
        investment,
      },
    });
  } catch (error) {
    await session.abortTransaction();
    logger.error("Error withdrawing investment:", error);
    next(error);
  } finally {
    session.endSession();
  }
};

export default {
  getInvestmentPlans,
  getInvestmentPlanById,
  getUserInvestments,
  createInvestment,
  getInvestmentById,
  getInvestmentStatistics,
  cancelInvestment,
  withdrawInvestment,
};
