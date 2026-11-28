import {
  buildEmailIdentityQuery,
  normalizeEmailAddress,
} from "../emailIdentity.js";

describe("email identity normalization", () => {
  test("normalizes Gmail and Googlemail aliases", () => {
    expect(normalizeEmailAddress("First.Last+promo@googlemail.com")).toBe(
      "firstlast@gmail.com",
    );
    expect(normalizeEmailAddress("firstlast@gmail.com")).toBe(
      "firstlast@gmail.com",
    );
  });

  test("preserves plus tags for non-Gmail providers", () => {
    expect(normalizeEmailAddress("User+promo@example.com")).toBe(
      "user+promo@example.com",
    );
  });

  test("matches legacy Gmail aliases that do not yet have normalizedEmail", () => {
    const query = buildEmailIdentityQuery("firstlast@gmail.com");
    const legacyEmailPattern = query.$or[1].email;

    expect(query.$or[0].normalizedEmail).toBe("firstlast@gmail.com");
    expect(legacyEmailPattern.test("first.last+promo@gmail.com")).toBe(true);
    expect(legacyEmailPattern.test("firstlast@googlemail.com")).toBe(true);
    expect(legacyEmailPattern.test("first.last.other@gmail.com")).toBe(false);
  });
});
