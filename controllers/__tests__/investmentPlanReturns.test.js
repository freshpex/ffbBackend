import {
  calculateROIAmount,
  resolvePlanReturnRate,
} from "../InvestmentController.js";

describe("investment plan return calculations", () => {
  test("calculates a plan's estimated return from its configured annual rate and term", () => {
    const plan = {
      annualInterestRate: 12,
      durationDays: 90,
    };

    expect(resolvePlanReturnRate(plan)).toBeCloseTo(2.958904, 5);
    expect(calculateROIAmount(10000, plan)).toBe(295.89);
  });

  test("uses the investment's saved rate so published plan changes do not rewrite history", () => {
    const updatedPlan = {
      annualInterestRate: 24,
      durationDays: 90,
    };
    const investmentSnapshot = { returnRate: 2.958904 };

    expect(resolvePlanReturnRate(updatedPlan, investmentSnapshot)).toBe(
      investmentSnapshot.returnRate,
    );
    expect(calculateROIAmount(10000, updatedPlan, investmentSnapshot)).toBe(
      295.89,
    );
  });

  test("rejects non-positive principal amounts in the calculator", () => {
    expect(calculateROIAmount(0, { annualInterestRate: 12, durationDays: 90 })).toBe(
      0,
    );
  });
});
