import { Injectable } from "@nestjs/common";
import nodemailer from "nodemailer";

type InvitationMail = {
  recipient: string;
  recipientName: string;
  organizationName: string;
  roleName: string;
  employeeNumber: string;
  organizationId: string;
  staffCompanyCode: number;
  branchName?: string | null;
  invitationToken: string;
  temporaryPassword: string;
  clientSurface: "WEB" | "MOBILE";
  expiresAt: Date;
  logoUrl?: string | null;
  primaryColor?: string;
  accentColor?: string;
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>'"]/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "'": "&#39;",
      '"': "&quot;",
    };
    return entities[character] ?? character;
  });

@Injectable()
export class MailService {
  private transporter() {
    const host = process.env.SMTP_HOST?.trim();
    if (!host) return null;
    const user = process.env.SMTP_USER?.trim();
    const password =
      process.env.SMTP_PASSWORD?.trim() || process.env.SMTP_PASS || "";
    return nodemailer.createTransport({
      host,
      port: Number(process.env.SMTP_PORT ?? 587),
      secure: process.env.SMTP_SECURE?.toLowerCase() === "true",
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
      ...(user
        ? {
            auth: {
              user,
              pass: password,
            },
          }
        : {}),
    });
  }

  async sendReservation(input: { recipient: string; bookingId: string; guest: string; outlet: string; business: string; startsAt: Date; partySize: number }) {
    const transporter = this.transporter();
    if (!transporter) throw new Error("Restaurant email delivery is not configured.");
    const fromAddress = process.env.MAIL_FROM_ADDRESS?.trim();
    const fromName = process.env.MAIL_FROM_NAME?.trim();
    const from = (fromAddress ? { address: fromAddress, name: fromName || "AllShops" } : undefined)
      || process.env.MAIL_FROM?.trim() || process.env.SMTP_FROM?.trim() || "AllShops <no-reply@allshops.app>";
    const startsAt = new Intl.DateTimeFormat("en-KE", {
      timeZone: "Africa/Nairobi", dateStyle: "full", timeStyle: "short",
    }).format(input.startsAt);
    const result = await transporter.sendMail({
      from,
      to: input.recipient,
      ...(process.env.MAIL_REPLY_TO?.trim() ? { replyTo: process.env.MAIL_REPLY_TO.trim() } : {}),
      messageId: `<reservation-${input.bookingId}@allshopspos.com>`,
      subject: "Your table reservation is confirmed",
      text: [
        `Hello ${input.guest},`, "",
        `Your reservation at ${input.business} · ${input.outlet} is confirmed.`,
        `Date and time: ${startsAt} (Nairobi)`,
        `Party size: ${input.partySize}`,
        `Booking reference: ${input.bookingId.slice(0, 8).toUpperCase()}`, "",
        "If your plans change, please contact the outlet.",
      ].join("\n"),
    });
    if (!result.accepted.length) throw new Error("The mail provider did not accept the reservation email.");
  }

  async sendPrivateEmployeeNotice(recipient: string, organizationId: string, caseId: string, entryId: string) {
    const transporter = this.transporter();
    if (!transporter) throw new Error("Employee email delivery is unavailable.");
    const link = new URL("/login", process.env.APP_URL ?? "http://localhost:3000");
    link.search = new URLSearchParams({ organization: organizationId, employeeNotice: caseId }).toString();
    const address = process.env.MAIL_FROM_ADDRESS?.trim();
    try {
      const result = await transporter.sendMail({
        from: address ? { address, name: process.env.MAIL_FROM_NAME?.trim() || "AllShops" }
          : process.env.MAIL_FROM?.trim() || process.env.SMTP_FROM?.trim() || "AllShops <no-reply@allshops.app>",
        to: recipient,
        messageId: `<employee-notice-${entryId}@allshopspos.com>`,
        subject: "You have a private employee notice",
        text: `Sign in to AllShops to view your notice, download the PDF or respond.\n\n${link.toString()}\n\nYou can also find it in Employee services.`,
      });
      if (!result.accepted.length) throw new Error("The mail provider did not accept the notice.");
    } finally {
      transporter.close();
    }
  }

  async sendInvitation(input: InvitationMail) {
    const transporter = this.transporter();
    if (!transporter) return { status: "NOT_CONFIGURED" as const };
    const appUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(
      /\/$/,
      "",
    );
    const invitationPath =
      input.clientSurface === "MOBILE"
        ? "mobile/staff-activation"
        : "staff-activation";
    const invitationUrl = `${appUrl}/${invitationPath}?token=${encodeURIComponent(input.invitationToken)}`;
    const staffSignInUrl =
      appUrl +
      "/staff-sign-in?organization=" +
      encodeURIComponent(input.organizationId);
    const branch = input.branchName ? ` at ${input.branchName}` : "";
    const primary = input.primaryColor ?? "#172C2B";
    const accent = input.accentColor ?? "#FFCF5C";
    const fromAddress = process.env.MAIL_FROM_ADDRESS?.trim();
    const fromName = process.env.MAIL_FROM_NAME?.trim();
    const from =
      (fromAddress
        ? fromName
          ? `${fromName} <${fromAddress}>`
          : fromAddress
        : process.env.MAIL_FROM?.trim()) ||
      process.env.SMTP_FROM?.trim() ||
      "AllShops <no-reply@allshops.app>";
    const logo = input.logoUrl
      ? `<img src="${escapeHtml(input.logoUrl)}" alt="" width="64" height="64" style="display:block;object-fit:contain;border-radius:14px;background:white;margin-bottom:18px" />`
      : "";
    await transporter.sendMail({
      from,
      ...(process.env.MAIL_REPLY_TO?.trim()
        ? { replyTo: process.env.MAIL_REPLY_TO.trim() }
        : {}),
      to: input.recipient,
      subject: `Your ${input.organizationName} AllShops account is ready`,
      text: [
        `Hello ${input.recipientName},`,
        "",
        `${input.organizationName} has created an AllShops account for you as ${input.roleName}${branch}.`,
        `Employee number: ${input.employeeNumber}`,
        "Company code: " + input.staffCompanyCode,
        `Temporary password: ${input.temporaryPassword}`,
        `Activate your account here: ${invitationUrl}`,
        "After activation, sign in with your employee number and temporary password. You will then choose a private password.",
        "Keep your staff sign-in link: " + staffSignInUrl,
        `This secure link expires ${input.expiresAt.toISOString()}.`,
        "",
        "If you were not expecting this invitation, you can ignore this email.",
      ].join("\n"),
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:${primary}">
        <div style="padding:28px;border-radius:18px;background:#f1fbf7;border-top:8px solid ${accent}">
          ${logo}<p style="color:${primary};font-weight:700">ALLSHOPS TEAM ACCESS</p>
          <h1 style="margin:8px 0">Welcome, ${escapeHtml(input.recipientName)}</h1>
          <p>${escapeHtml(input.organizationName)} has created an account for you as <strong>${escapeHtml(input.roleName)}</strong>${escapeHtml(branch)}.</p>
          <p style="padding:12px 14px;border-radius:10px;background:white"><strong>Employee number:</strong> ${escapeHtml(input.employeeNumber)}<br><strong>Company code:</strong> ${input.staffCompanyCode}<br><strong>Temporary password:</strong> <code style="font-size:16px">${escapeHtml(input.temporaryPassword)}</code></p>
          <p style="margin:28px 0"><a href="${escapeHtml(invitationUrl)}" style="padding:14px 20px;border-radius:10px;background:${primary};color:white;text-decoration:none;font-weight:700">Activate my account</a></p>
          <p>After activation, sign in with your employee number and temporary password. AllShops will ask you to choose a private password.</p>
          <p><a href="${escapeHtml(staffSignInUrl)}">Staff sign-in link</a> &middot; Save this link for future use.</p>
          <p style="font-size:13px;color:#60766f">This one-time link expires ${escapeHtml(input.expiresAt.toLocaleString("en-KE"))}. Never share the link or temporary password.</p>
        </div>
      </div>`,
    });
    return { status: "SENT" as const };
  }

  async sendAccountActivation(input: {
    recipient: string;
    recipientName: string;
    token: string;
    expiresAt: Date;
    clientSurface?: "WEB" | "MOBILE";
  }) {
    return this.sendAccountLink({
      ...input,
      path: "activate-account",
      clientSurface: input.clientSurface,
      subject: "Activate your AllShops account",
      eyebrow: "VERIFY YOUR EMAIL",
      heading: `Welcome to AllShops, ${input.recipientName}`,
      message:
        "Confirm this email address to finish securing your new AllShops account.",
      action: "Activate my account",
    });
  }

  async sendPasswordReset(input: {
    recipient: string;
    recipientName: string;
    token: string;
    expiresAt: Date;
    clientSurface?: "WEB" | "MOBILE";
  }) {
    return this.sendAccountLink({
      ...input,
      path: "reset-password",
      clientSurface: input.clientSurface,
      subject: "Reset your AllShops password",
      eyebrow: "PASSWORD RECOVERY",
      heading: "Choose a new password",
      message:
        "A password reset was requested for your AllShops account. If this was not you, ignore this message.",
      action: "Reset my password",
    });
  }

  private async sendAccountLink(input: {
    recipient: string;
    recipientName: string;
    token: string;
    expiresAt: Date;
    path: string;
    subject: string;
    eyebrow: string;
    heading: string;
    message: string;
    action: string;
    clientSurface?: "WEB" | "MOBILE";
  }) {
    const transporter = this.transporter();
    if (!transporter) return { status: "NOT_CONFIGURED" as const };
    const appUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(
      /\/$/,
      "",
    );
    const path =
      input.clientSurface === "MOBILE" ? `mobile/${input.path}` : input.path;
    const url = `${appUrl}/${path}?token=${encodeURIComponent(input.token)}`;
    const fromAddress = process.env.MAIL_FROM_ADDRESS?.trim();
    const fromName = process.env.MAIL_FROM_NAME?.trim();
    const from =
      (fromAddress
        ? fromName
          ? `${fromName} <${fromAddress}>`
          : fromAddress
        : process.env.MAIL_FROM?.trim()) ||
      process.env.SMTP_FROM?.trim() ||
      "AllShops <no-reply@allshops.app>";
    await transporter.sendMail({
      from,
      ...(process.env.MAIL_REPLY_TO?.trim()
        ? { replyTo: process.env.MAIL_REPLY_TO.trim() }
        : {}),
      to: input.recipient,
      subject: input.subject,
      text: [
        `Hello ${input.recipientName},`,
        "",
        input.message,
        url,
        `This one-time link expires ${input.expiresAt.toISOString()}.`,
      ].join("\n"),
      html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#172c2b">
        <div style="padding:30px;border-radius:20px;background:#f1fbf7;border-top:8px solid #ffcf5c">
          <p style="font-weight:800;letter-spacing:.08em">${escapeHtml(input.eyebrow)}</p>
          <h1>${escapeHtml(input.heading)}</h1>
          <p>${escapeHtml(input.message)}</p>
          <p style="margin:30px 0"><a href="${escapeHtml(url)}" style="padding:14px 22px;border-radius:11px;background:#087f5b;color:white;text-decoration:none;font-weight:800">${escapeHtml(input.action)}</a></p>
          <p style="font-size:13px;color:#60766f">This secure link expires ${escapeHtml(input.expiresAt.toLocaleString("en-KE"))} and can only be used once.</p>
        </div>
      </div>`,
    });
    return { status: "SENT" as const };
  }
}
