import nodemailer from "nodemailer";

export function fakeMailbox({ disabled = false } = {}) {
  const messages = [];
  return {
    messages,
    disabled,
    async send(message) {
      if (disabled) return { skipped: true, reason: "disabled" };
      messages.push(message);
      return { accepted: [message.to] };
    },
  };
}

export function disabledMailbox() {
  return {
    disabled: true,
    async send() {
      return { skipped: true, reason: "disabled" };
    },
  };
}

export function smtpMailbox(env = process.env) {
  if (String(env.EMAIL_ENABLED ?? "").toLowerCase() === "false") {
    return disabledMailbox();
  }
  const port = Number(env.SMTP_PORT || 1025);
  const local = !env.SMTP_HOST && env.NODE_ENV !== "production";
  if (!local && (!env.SMTP_HOST || !env.MAIL_FROM))
    throw Error("Configure SMTP_HOST and MAIL_FROM.");
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST || "127.0.0.1",
    port,
    secure: port === 465,
    requireTLS: !local && port !== 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    connectionTimeout: 10000,
    socketTimeout: 15000,
  });
  return {
    disabled: false,
    send({ to, purpose, code, text, subject, messageId }) {
      const from = env.MAIL_FROM || "Hirevia AI <accounts@shortlane.test>";
      if (purpose === "reminder") return transport.sendMail({
        from,
        to: { address: to, name: "" }, subject: "Hirevia AI reminder", text, messageId,
      });
      if (purpose === "notification") return transport.sendMail({
        from,
        to: { address: to, name: "" },
        subject: subject || "Hirevia AI notification",
        text,
        messageId,
      });
      const action = purpose === "verify" ? "verify your email" : "reset your password";
      return transport.sendMail({
        from,
        to: { address: to, name: "" },
        subject: "Hirevia AI code to " + action,
        text: "Use " + code + " to " + action + ". This code expires in 10 minutes. If you did not request it, ignore this email.",
      });
    },
  };
}
