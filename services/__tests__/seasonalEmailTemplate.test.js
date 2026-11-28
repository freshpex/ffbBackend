import {
  DEFAULT_EMAIL_TEMPLATES,
  buildAdminEmailHtml,
  renderHandlebars,
} from "../emailTemplates.js";
import { SEASONAL_EMAIL_KEY } from "../seasonalEmailTemplate.js";

describe("festive campaign template", () => {
  test("is available alongside existing templates with a complete text alternative", () => {
    const template = DEFAULT_EMAIL_TEMPLATES[SEASONAL_EMAIL_KEY];
    expect(template.description).toContain("Festive season");
    expect(template.text).toContain("https://ffbroker.cam/login");
    expect(template.text).toContain("Returns are not guaranteed");
    expect(DEFAULT_EMAIL_TEMPLATES.kyc_approved_user).toBeDefined();
  });

  test("keeps the festive design for edited admin messages and escapes content", () => {
    const html = buildAdminEmailHtml({
      templateKey: SEASONAL_EMAIL_KEY,
      title: "New <chapter>",
      message:
        "Hi {{name}},\n\n01 / PLAN\nYour edited goal.\n\n<script>bad()</script>",
    });
    const rendered = renderHandlebars(html, { name: "Alex <Taylor>" });
    expect(rendered).toContain("THE FESTIVE EDIT");
    expect(rendered).toContain("New &lt;chapter&gt;");
    expect(rendered).toContain("Alex &lt;Taylor&gt;");
    expect(rendered).toContain("Your edited goal.");
    expect(rendered).toContain('href="https://ffbroker.cam/login"');
    expect(rendered).not.toContain("<script>");
    expect(rendered).not.toContain("{{name}}");
  });

  test("leaves other email layouts on the existing branded renderer", () => {
    const html = buildAdminEmailHtml({
      templateKey: "kyc_approved_user",
      title: "Approved",
      message: "Existing content",
    });
    expect(html).toContain("Existing content");
    expect(html).not.toContain("THE FESTIVE EDIT");
  });
});
