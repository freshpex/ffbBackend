import {
  __testables,
  EmailOtpError,
} from "../emailOtpService.js";

describe("emailOtpService validation helpers", () => {
  test("parses valid addresses and normalizes Gmail aliases", () => {
    expect(__testables.parseEmailAddress("First.Last+news@gmail.com")).toEqual({
      email: "first.last+news@gmail.com",
      domain: "gmail.com",
      normalizedEmail: "firstlast@gmail.com",
    });
  });

  test("rejects malformed email addresses", () => {
    expect(() => __testables.parseEmailAddress("not-an-email")).toThrow(
      EmailOtpError,
    );
  });

  test("blocks disposable domains and their subdomains", () => {
    expect(__testables.isDisposableEmailDomain("mailinator.com")).toBe(true);
    expect(__testables.isDisposableEmailDomain("sub.mailinator.com")).toBe(
      true,
    );
    expect(__testables.isDisposableEmailDomain("gmail.com")).toBe(false);
  });

  test("includes environment-configured disposable domains", () => {
    const previous = process.env.DISPOSABLE_EMAIL_DOMAINS;
    process.env.DISPOSABLE_EMAIL_DOMAINS = "temporary.example, throwaway.test";
    try {
      expect(__testables.isDisposableEmailDomain("temporary.example")).toBe(
        true,
      );
      expect(__testables.isDisposableEmailDomain("gmail.com")).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.DISPOSABLE_EMAIL_DOMAINS;
      } else {
        process.env.DISPOSABLE_EMAIL_DOMAINS = previous;
      }
    }
  });

  test("hashes OTPs deterministically using the configured server secret", () => {
    const previous = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "test-otp-secret";
    try {
      expect(__testables.hashOtp("user@example.com", "123456")).toBe(
        __testables.hashOtp("user@example.com", "123456"),
      );
      expect(__testables.hashOtp("user@example.com", "123456")).not.toBe(
        __testables.hashOtp("user@example.com", "123457"),
      );
    } finally {
      if (previous === undefined) {
        delete process.env.JWT_SECRET;
      } else {
        process.env.JWT_SECRET = previous;
      }
    }
  });
});
