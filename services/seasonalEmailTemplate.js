const escape = (value = "") =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

export const SEASONAL_EMAIL_KEY = "festive_season_user";
export const SEASONAL_EMAIL_TITLE = "Your next chapter. A clearer plan.";
export const SEASONAL_EMAIL_MESSAGE = `Hi {{name}},

Between the celebrations and plans for the new year, make a little space for your financial goals.

We’ve refreshed FFB with a smoother mobile experience and tools to help you plan your next move.

01 / PLAN YOUR NEXT CHAPTER
Set a personal investment target and follow your progress in your goals hub.

02 / INVEST WITH CLARITY
Compare investment amounts, durations and estimated returns before choosing a plan that fits your goals.

03 / TRADE WITH A PLAN
Access your trading tools and educational resources from your dashboard. Review the risks before opening a position.

04 / SHARE THE JOURNEY
Invite a friend using your personal referral link and track eligible rewards in one place.

Take a fresh look at your dashboard. Your goals. Your pace. Your next move.

Here’s to meaningful progress,
The Fidelity First Brokers Team`;

export function buildSeasonalEmailHtml({
  title = SEASONAL_EMAIL_TITLE,
  message = SEASONAL_EMAIL_MESSAGE,
} = {}) {
  const body = String(message)
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean)
    .map((paragraph) => {
      const lines = paragraph.split("\n");
      if (/^0[1-4] \/ /.test(lines[0]))
        return `<tr><td style="padding:20px 0;border-top:1px solid #293448"><p style="margin:0 0 9px;color:#d4bcff;font-size:12px;font-weight:bold;letter-spacing:1px">${escape(lines.shift())}</p><p style="margin:0;color:#c2cee0;font-size:15px;line-height:25px">${lines.map(escape).join("<br>")}</p></td></tr>`;
      return `<tr><td style="padding:0 0 20px;color:#c2cee0;font-size:16px;line-height:27px">${lines.map(escape).join("<br>")}</td></tr>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>body{margin:0;padding:0}table{border-collapse:collapse}@media(max-width:600px){.email-outer{padding:16px 10px!important}.email-content{padding:30px 22px!important}.email-title{font-size:34px!important;line-height:40px!important}}</style></head>
<body style="margin:0;background-color:#080d17;font-family:Arial,Helvetica,sans-serif">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">A fresh mobile experience, clearer comparisons and your next financial goal.</div>
<table role="presentation" width="100%" style="background-color:#080d17"><tr><td class="email-outer" align="center" style="padding:40px 16px">
<table role="presentation" width="100%" style="max-width:600px"><tr><td style="padding:0 8px 24px;color:#ffffff;font-size:20px;font-weight:bold"><span style="color:#c4a7ff">FFB</span> &nbsp;/&nbsp; Fidelity First Brokers</td></tr>
<tr><td style="background-color:#121b2b;border:1px solid #293448;border-radius:20px"><table role="presentation" width="100%"><tr><td height="5" style="background-color:#b496f5;font-size:1px;line-height:5px">&nbsp;</td></tr>
<tr><td class="email-content" style="padding:40px"><p style="margin:0 0 20px;color:#e5c58b;font-size:11px;font-weight:bold;letter-spacing:3px">THE FESTIVE EDIT</p><h1 class="email-title" style="margin:0 0 28px;color:#e4d6ff;font-size:42px;line-height:48px;letter-spacing:-1px">${escape(title)}</h1>
<table role="presentation" width="100%">${body}</table>
<table role="presentation" width="100%"><tr><td align="center" bgcolor="#b496f5" style="border-radius:10px;background-color:#b496f5;mso-padding-alt:18px 20px"><a href="https://ffbroker.cam/login" style="display:block;padding:18px 20px;color:#111827;text-decoration:none;font-size:16px;font-weight:bold">Log In &amp; Explore FFB &rarr;</a></td></tr></table>
<p style="margin:16px 0 0;color:#a7b5cb;font-size:12px;text-align:center;line-height:20px">Your next move starts with a thoughtful plan.</p></td></tr></table></td></tr>
<tr><td style="padding:26px 16px;color:#a7b5cb;font-size:12px;line-height:20px;text-align:center"><p style="margin:0 0 14px">Investing and trading involve risk, including loss of capital. Returns are not guaranteed. Review plan terms, trading risks and referral eligibility before participating.</p><a href="https://ffbroker.cam/contact" style="color:#c4a7ff">Contact FFB</a> &nbsp;&middot;&nbsp; <a href="mailto:support@ffbroker.cam?subject=Unsubscribe%20from%20marketing%20emails" style="color:#c4a7ff">Request to unsubscribe</a></td></tr>
</table></td></tr></table></body></html>`;
}
