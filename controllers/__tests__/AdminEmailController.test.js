import { jest } from "@jest/globals";

const findUsers = jest.fn();
const getAdmins = jest.fn();
const getTemplate = jest.fn();
const sendEmail = jest.fn();

jest.unstable_mockModule("../../models/User.js", () => ({
  default: { find: findUsers },
}));
jest.unstable_mockModule("../../middleware/logger.js", () => ({
  default: { error: jest.fn(), warn: jest.fn() },
}));
jest.unstable_mockModule("../../services/emailService.js", () => ({
  getAdminRecipientEmails: getAdmins,
  getEmailTemplate: getTemplate,
  listEmailTemplates: jest.fn(),
  sendEmail,
  sendTemplateEmail: jest.fn(),
  upsertEmailTemplate: jest.fn(),
}));

const { adminSendEmail } = await import("../AdminEmailController.js");

const users = Array.from({ length: 6 }, (_, index) => ({
  _id: String(index + 1).padStart(24, "0"),
  firstName: `Customer${index + 1}`,
  lastName: "Example",
  email: `customer${index + 1}@example.com`,
}));
const accepted = {
  ok: true,
  result: { Messages: [{ Status: "success" }] },
};
const content = {
  subject: "Update for {{name}}",
  message: "Hello {{name}}, your address is {{email}}. {{dashboardLink}}",
};

async function request(body) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  const next = jest.fn();
  await adminSendEmail({ body }, res, next);
  return { res, next, response: res.json.mock.calls[0]?.[0] };
}

beforeEach(() => {
  jest.clearAllMocks();
  findUsers.mockImplementation(({ _id }) => ({
    select: () => ({
      lean: async () => users.filter((user) => _id.$in.includes(user._id)),
    }),
  }));
  getAdmins.mockResolvedValue([]);
  getTemplate.mockResolvedValue({
    subject: "Saved update for {{name}}",
    html: "<p>{{name}}: {{email}}</p>",
    text: "{{name}}: {{email}}",
  });
  sendEmail.mockResolvedValue(accepted);
});

describe("admin email batches", () => {
  test("sends five private, independently personalized messages", async () => {
    const { res, next, response } = await request({
      ...content,
      toUserIds: users.slice(0, 5).map((user) => user._id),
      variables: {
        name: "Wrong recipient",
        email: "wrong@example.com",
        dashboardLink: "https://example.com/dashboard",
      },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(sendEmail).toHaveBeenCalledTimes(5);
    sendEmail.mock.calls.forEach(([mail], index) => {
      expect(mail.to).toEqual([
        {
          email: users[index].email,
          name: `${users[index].firstName} Example`,
        },
      ]);
      expect(mail.subject).toBe(`Update for Customer${index + 1} Example`);
      expect(mail.text).toContain(users[index].email);
      expect(mail.html).toContain(users[index].firstName);
      expect(mail.text).toContain("https://example.com/dashboard");
      expect(mail.text).not.toContain("wrong@example.com");
    });
    expect(response.data.recipients).toEqual(
      users.slice(0, 5).map((user) => user.email),
    );
    expect(response.data.failedRecipients).toEqual([]);
    expect(response.data.deliveryStatus).toBe("sent");
  });

  test("rejects more than five selected users before lookup or delivery", async () => {
    const { next } = await request({
      ...content,
      toUserIds: users.map((user) => user._id),
    });
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 }),
    );
    expect(findUsers).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test("counts a different legacy user toward the selected-user limit", async () => {
    const { next } = await request({
      ...content,
      toUserIds: users.slice(0, 5).map((user) => user._id),
      toUserId: users[5]._id,
    });
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 }),
    );
    expect(findUsers).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test.each(
    ["not-an-array", ["invalid-id"], [null], [{ $ne: null }]].map(
      (toUserIds) => ({ toUserIds }),
    ),
  )("rejects malformed user selections: %j", async ({ toUserIds }) => {
    const { next } = await request({ ...content, toUserIds });
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 }),
    );
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test("does not send any messages when a selected user no longer exists", async () => {
    const { next } = await request({
      ...content,
      toUserIds: [users[0]._id, "ffffffffffffffffffffffff"],
    });
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 404 }),
    );
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test("deduplicates mixed recipient sources without losing user personalization", async () => {
    getAdmins.mockResolvedValue([" CUSTOMER1@example.com "]);
    const { next, response } = await request({
      ...content,
      toUserIds: [users[0]._id, users[0]._id],
      toUserId: users[0]._id,
      toEmail: "CUSTOMER1@example.com",
      toAdmins: true,
    });
    expect(next).not.toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail.mock.calls[0][0].subject).toBe(
      "Update for Customer1 Example",
    );
    expect(response.data.recipients).toEqual([users[0].email]);
  });

  test.each([{ toEmail: "external@example.com" }, { toAdmins: true }])(
    "enforces the total cap across legacy sources: %j",
    async (extra) => {
      getAdmins.mockResolvedValue(["admin@example.com"]);
      const { next } = await request({
        ...content,
        toUserIds: users.slice(0, 5).map((user) => user._id),
        ...extra,
      });
      expect(next).toHaveBeenCalledWith(
        expect.objectContaining({ statusCode: 400 }),
      );
      expect(sendEmail).not.toHaveBeenCalled();
    },
  );

  test("keeps the legacy single-user template API working", async () => {
    const { next, response } = await request({
      templateKey: "maintenance",
      toUserId: users[0]._id,
    });
    expect(next).not.toHaveBeenCalled();
    expect(getTemplate).toHaveBeenCalledWith("maintenance");
    expect(sendEmail.mock.calls[0][0].text).toBe(
      "Customer1 Example: customer1@example.com",
    );
    expect(response.success).toBe(true);
  });

  test("preserves recipient punctuation in subject/text and escapes it in HTML", async () => {
    findUsers.mockReturnValue({
      select: () => ({
        lean: async () => [{ ...users[0], firstName: "Alex & Morgan" }],
      }),
    });
    const { next } = await request({ ...content, toUserId: users[0]._id });
    expect(next).not.toHaveBeenCalled();
    const mail = sendEmail.mock.calls[0][0];
    expect(mail.subject).toBe("Update for Alex & Morgan Example");
    expect(mail.text).toContain("Hello Alex & Morgan Example");
    expect(mail.html).toContain("Alex &amp; Morgan Example");
  });

  test("reports a known rejection separately and continues the batch without retry", async () => {
    sendEmail
      .mockResolvedValueOnce(accepted)
      .mockResolvedValueOnce({
        ok: false,
        error: { statusCode: 400, message: "Rejected" },
      })
      .mockResolvedValueOnce(accepted);
    const { next, response } = await request({
      ...content,
      toUserIds: users.slice(0, 3).map((user) => user._id),
    });
    expect(next).not.toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledTimes(3);
    expect(response.data.recipients).toEqual([users[0].email, users[2].email]);
    expect(response.data.failedRecipients).toEqual([
      expect.objectContaining({ email: users[1].email, status: "failed" }),
    ]);
    expect(response.data.deliveryStatus).toBe("partial");
  });

  test("treats a provider message error in a successful HTTP response as a failure", async () => {
    sendEmail.mockResolvedValue({
      ok: true,
      result: { Messages: [{ Status: "error" }] },
    });
    const { response } = await request({ ...content, toUserId: users[0]._id });
    expect(response.success).toBe(false);
    expect(response.data.recipients).toEqual([]);
    expect(response.data.failedRecipients[0].status).toBe("failed");
  });

  test("reports a timeout as uncertain delivery, without retrying or claiming success", async () => {
    sendEmail.mockRejectedValue(new Error("Connection timed out"));
    const { next, response } = await request({
      ...content,
      toUserId: users[0]._id,
    });
    expect(next).not.toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(response.success).toBe(false);
    expect(response.data.recipients).toEqual([]);
    expect(response.data.deliveryStatus).toBe("unknown");
    expect(response.data.failedRecipients[0].status).toBe("unknown");
  });

  test("does not report malformed provider responses as successful delivery", async () => {
    sendEmail.mockResolvedValue({ ok: true, result: { Messages: {} } });
    const { next, response } = await request({
      ...content,
      toUserId: users[0]._id,
    });
    expect(next).not.toHaveBeenCalled();
    expect(response.data.recipients).toEqual([]);
    expect(response.data.failedRecipients[0].status).toBe("unknown");
  });

  test("classifies missing email configuration as a known failure", async () => {
    sendEmail.mockRejectedValue(
      Object.assign(new Error("Missing configuration"), {
        type: "email_not_configured",
      }),
    );
    const { response } = await request({
      ...content,
      toUserId: users[0]._id,
    });
    expect(response.data.deliveryStatus).toBe("failed");
    expect(response.data.failedRecipients[0].status).toBe("failed");
  });

  test("validates template rendering for every recipient before dispatch", async () => {
    const { next } = await request({
      subject: "{{#if}}",
      message: "Update",
      toUserIds: users.slice(0, 2).map((user) => user._id),
    });
    expect(next).toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test("rejects invalid content for the whole batch before dispatch", async () => {
    const { next } = await request({
      subject: "Valid subject",
      toUserIds: users.slice(0, 2).map((user) => user._id),
    });
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 }),
    );
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test("rejects an invalid external address before dispatch to selected users", async () => {
    const { next } = await request({
      ...content,
      toUserId: users[0]._id,
      toEmail: "not-an-email",
    });
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 400 }),
    );
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
