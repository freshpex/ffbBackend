import logger from "../middleware/logger.js";
import { ApiError } from "../middleware/errorHandler.js";
import User from "../models/User.js";
import {
  getAdminRecipientEmails,
  getEmailTemplate,
  listEmailTemplates,
  sendEmail,
  upsertEmailTemplate,
} from "../services/emailService.js";
import {
  buildAdminEmailHtml,
  renderHandlebars,
} from "../services/emailTemplates.js";

const MAX_EMAIL_RECIPIENTS = 5;
const isEmailAddress = (value) =>
  typeof value === "string" &&
  value.trim().length <= 254 &&
  /^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(value.trim());

const recipientLimitError = () =>
  new ApiError(
    `Choose no more than ${MAX_EMAIL_RECIPIENTS} recipients per email batch.`,
    400,
    "validation_error",
  );

const getDeliveryOutcome = (result, error) => {
  const providerMessages = result?.result?.Messages;
  if (
    result?.ok === true &&
    Array.isArray(providerMessages) &&
    providerMessages.length > 0 &&
    providerMessages.every((entry) => entry.Status === "success")
  ) {
    return null;
  }

  const providerError = error || result?.error;
  const statusCode = Number(
    providerError?.statusCode ||
      providerError?.response?.status ||
      providerError?.status,
  );
  const rejected =
    (Array.isArray(providerMessages) &&
      providerMessages.some((entry) => entry?.Status === "error")) ||
    (statusCode >= 400 && statusCode < 500) ||
    ["email_not_configured", "validation_error"].includes(providerError?.type);

  return rejected
    ? {
        status: "failed",
        message: "The email service did not accept this message.",
      }
    : {
        status: "unknown",
        message:
          "Delivery could not be confirmed. Check delivery before sending again.",
      };
};

export const adminListEmailTemplates = async (req, res, next) => {
  try {
    const templates = await listEmailTemplates();
    res.status(200).json({ success: true, data: templates });
  } catch (err) {
    next(err);
  }
};

export const adminGetEmailTemplate = async (req, res, next) => {
  try {
    const { templateKey } = req.params;
    const template = await getEmailTemplate(templateKey);
    res.status(200).json({ success: true, data: template });
  } catch (err) {
    next(err);
  }
};

export const adminUpsertEmailTemplate = async (req, res, next) => {
  try {
    const { templateKey } = req.params;
    const { title, subject, html, text, message, description } = req.body || {};

    const saved = await upsertEmailTemplate({
      templateKey,
      title,
      subject,
      html,
      text,
      message,
      description,
      updatedBy: req.user?._id,
    });

    res.status(200).json({
      success: true,
      message: "Template saved",
      data: {
        key: saved.key,
        updatedAt: saved.updatedAt,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const adminSendEmail = async (req, res, next) => {
  try {
    const {
      templateKey,
      toEmail,
      toUserId,
      toUserIds,
      toAdmins,
      variables,
      subject,
      title,
      html,
      text,
      message,
    } = req.body || {};

    const hasCustomContent = [subject, html, text, message].some(
      (value) => typeof value === "string" && value.trim(),
    );

    if (!templateKey && !hasCustomContent) {
      throw new ApiError("templateKey is required", 400, "validation_error");
    }

    if (
      hasCustomContent &&
      (!subject || typeof subject !== "string" || !subject.trim())
    ) {
      throw new ApiError("Email subject is required", 400, "validation_error");
    }

    if (
      hasCustomContent &&
      (!html || typeof html !== "string" || !html.trim()) &&
      (!text || typeof text !== "string" || !text.trim()) &&
      (!message || typeof message !== "string" || !message.trim())
    ) {
      throw new ApiError("Email message is required", 400, "validation_error");
    }

    if (toUserIds !== undefined && !Array.isArray(toUserIds)) {
      throw new ApiError("toUserIds must be an array", 400, "validation_error");
    }
    if (toUserIds?.length > MAX_EMAIL_RECIPIENTS) {
      throw recipientLimitError();
    }
    const requestedIds = [
      ...(toUserIds || []),
      ...(toUserId === undefined || toUserId === "" ? [] : [toUserId]),
    ];
    if (
      requestedIds.some(
        (id) => typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id),
      )
    ) {
      throw new ApiError("Select valid users", 400, "validation_error");
    }
    const userIds = [...new Set(requestedIds.map((id) => id.toLowerCase()))];
    if (userIds.length > MAX_EMAIL_RECIPIENTS) throw recipientLimitError();
    if (toEmail !== undefined && toEmail !== "" && !isEmailAddress(toEmail)) {
      throw new ApiError(
        "Enter a valid email address",
        400,
        "validation_error",
      );
    }
    if (toAdmins !== undefined && typeof toAdmins !== "boolean") {
      throw new ApiError("toAdmins must be a boolean", 400, "validation_error");
    }
    if (
      variables !== undefined &&
      (!variables || typeof variables !== "object" || Array.isArray(variables))
    ) {
      throw new ApiError(
        "variables must be an object",
        400,
        "validation_error",
      );
    }

    const recipientsByEmail = new Map();
    const addRecipient = (recipient) => {
      if (!isEmailAddress(recipient.email)) {
        throw new ApiError(
          "A selected recipient has no valid email address",
          400,
          "validation_error",
        );
      }
      const email = recipient.email.trim().toLowerCase();
      if (!recipientsByEmail.has(email)) {
        recipientsByEmail.set(email, { ...recipient, email });
      }
    };

    if (userIds.length) {
      const selectedUsers = await User.find({ _id: { $in: userIds } })
        .select("email firstName lastName username")
        .lean();
      const usersById = new Map(
        selectedUsers.map((user) => [String(user._id), user]),
      );
      for (const id of userIds) {
        const user = usersById.get(id);
        if (!user) {
          throw new ApiError(
            "A selected user no longer exists. Refresh your selection.",
            404,
            "not_found",
          );
        }
        addRecipient({
          email: user.email,
          name:
            `${user.firstName || ""} ${user.lastName || ""}`.trim() ||
            user.username ||
            "Customer",
        });
      }
    }
    if (toEmail) addRecipient({ email: toEmail });
    if (toAdmins) {
      const adminEmails = await getAdminRecipientEmails();
      adminEmails.forEach((email) => addRecipient({ email }));
    }

    const recipients = [...recipientsByEmail.values()];
    if (!recipients.length) {
      throw new ApiError(
        "Choose at least one recipient",
        400,
        "validation_error",
      );
    }
    if (recipients.length > MAX_EMAIL_RECIPIENTS) throw recipientLimitError();

    const template = hasCustomContent
      ? {
          subject,
          html:
            html ||
            buildAdminEmailHtml({
              templateKey,
              title: title || subject,
              message: message || text,
            }),
          text: text || message || "",
        }
      : await getEmailTemplate(templateKey);

    // Prepare the entire batch before dispatch, then keep every address private.
    const emails = recipients.map((recipient) => {
      const renderVariables = {
        ...(variables || {}),
        name: recipient.name || "Customer",
        email: recipient.email,
      };
      return {
        to: [recipient],
        subject: renderHandlebars(template.subject, renderVariables, {
          noEscape: true,
        }),
        html: template.html
          ? renderHandlebars(template.html, renderVariables)
          : "",
        text: template.text
          ? renderHandlebars(template.text, renderVariables, { noEscape: true })
          : "",
        customId: hasCustomContent
          ? `admin-send:custom:${templateKey || "manual"}`
          : `admin-send:${templateKey}`,
      };
    });
    if (
      emails.some((email) => !email.subject || (!email.html && !email.text))
    ) {
      throw new ApiError(
        "Email subject and message are required",
        400,
        "validation_error",
      );
    }

    const sentRecipients = [];
    const failedRecipients = [];
    for (const email of emails) {
      let outcome;
      try {
        const result = await sendEmail(email);
        outcome = getDeliveryOutcome(result);
      } catch (err) {
        outcome = getDeliveryOutcome(null, err);
        logger.error("Admin email recipient send error", {
          message: err?.message,
        });
      }
      if (outcome) {
        failedRecipients.push({ email: email.to[0].email, ...outcome });
      } else {
        sentRecipients.push(email.to[0].email);
      }
    }

    const deliveryStatus = !failedRecipients.length
      ? "sent"
      : sentRecipients.length
        ? "partial"
        : failedRecipients.some((recipient) => recipient.status === "unknown")
          ? "unknown"
          : "failed";

    res.status(200).json({
      success: failedRecipients.length === 0,
      data: {
        recipients: sentRecipients,
        failedRecipients,
        deliveryStatus,
      },
    });
  } catch (err) {
    logger.error("Admin send email error", { message: err?.message });
    next(err);
  }
};

export default {
  adminListEmailTemplates,
  adminGetEmailTemplate,
  adminUpsertEmailTemplate,
  adminSendEmail,
};
